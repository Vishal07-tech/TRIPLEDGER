import { afterAll, describe, expect, it } from 'vitest';

import app from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';

type RegisteredUser = { id: string; token: string; email: string };

async function request(baseUrl: string, method: string, path: string, token?: string, body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { response, payload: await response.json() };
}

describe('Location safety alerts', () => {
  it('notifies every trip member immediately about SOS and lost-phone reports', async () => {
    const server = app.listen(0);
    const emailPrefix = `location-safety-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const users: RegisteredUser[] = [];
    let tripId: string | undefined;

    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Server did not bind to a TCP port.');
      const baseUrl = `http://127.0.0.1:${address.port}`;

      for (const [index, label] of ['Owner', 'Member', 'Outsider'].entries()) {
        const { response, payload } = await request(baseUrl, 'POST', '/api/auth/register', undefined, {
          email: `${emailPrefix}-${index}@example.com`,
          password: 'StrongPass!123',
          fullName: label,
        });
        expect(response.status).toBe(201);
        users.push({ id: payload.user.id, token: payload.token, email: payload.user.email });
      }
      const [owner, member, outsider] = users;

      const tripResult = await request(baseUrl, 'POST', '/api/trips', owner.token, {
        name: 'Safety trip',
        baseCurrency: 'INR',
      });
      expect(tripResult.response.status).toBe(201);
      tripId = tripResult.payload.trip.id;

      await prisma.tripMember.create({
        data: { tripId: tripId!, userId: member.id, role: 'MEMBER' },
      });

      // The member shares a position first so the owner's phone can be reported lost later.
      const shared = await request(baseUrl, 'PUT', `/api/trips/${tripId}/locations`, member.token, {
        latitude: 12.9716,
        longitude: 77.5946,
      });
      expect(shared.response.status).toBe(200);

      // Owner sends an SOS with a fresh position.
      const sos = await request(baseUrl, 'POST', `/api/trips/${tripId}/sos`, owner.token, {
        latitude: 12.972,
        longitude: 77.595,
        note: 'Need help near the station',
      });
      expect(sos.response.status).toBe(201);
      expect(sos.payload.sos.note).toBe('Need help near the station');

      const memberNotifications = await request(baseUrl, 'GET', `/api/trips/${tripId}/notifications`, member.token);
      expect(memberNotifications.response.status).toBe(200);
      const sosAlert = memberNotifications.payload.notifications.find(
        (notification: { type: string }) => notification.type === 'SOS_ALERT',
      );
      expect(sosAlert).toMatchObject({
        title: 'SOS from Owner',
        resolvedAt: null,
        isRead: false,
      });
      expect(sosAlert.message).toContain('Safety trip');

      // The owner sees the SOS in the public location feed too.
      const locations = await request(baseUrl, 'GET', `/api/trips/${tripId}/locations`, member.token);
      expect(locations.response.status).toBe(200);
      const ownerRow = locations.payload.members.find((row: { userId: string }) => row.userId === owner.id);
      expect(ownerRow.sosAt).toBeTruthy();
      expect(ownerRow.latitude).toBe(12.972);

      // An outsider cannot read or raise alerts for this trip.
      const outsiderAlerts = await request(baseUrl, 'GET', `/api/trips/${tripId}/notifications`, outsider.token);
      expect(outsiderAlerts.response.status).toBe(403);

      // Member reports the owner's phone lost → every other member gets a notification.
      const lost = await request(baseUrl, 'POST', `/api/trips/${tripId}/locations/lost`, member.token, {
        userId: owner.id,
        note: 'Left in the cab',
      });
      expect(lost.response.status).toBe(201);

      const ownerNotifications = await request(baseUrl, 'GET', `/api/trips/${tripId}/notifications`, owner.token);
      expect(ownerNotifications.response.status).toBe(200);
      const lostAlert = ownerNotifications.payload.notifications.find(
        (notification: { type: string }) => notification.type === 'LOST_PHONE_REPORTED',
      );
      expect(lostAlert).toMatchObject({ title: 'Owner’s phone reported lost', resolvedAt: null });
      expect(lostAlert.message).toContain('Left in the cab');
      expect(lostAlert.message).toContain('Member');

      // Clearing the lost report resolves the alert for everyone.
      const cleared = await request(baseUrl, 'DELETE', `/api/trips/${tripId}/locations/lost?userId=${owner.id}`, member.token);
      expect(cleared.response.status).toBe(200);
      const afterClear = await request(baseUrl, 'GET', `/api/trips/${tripId}/notifications`, owner.token);
      const clearedAlert = afterClear.payload.notifications.find(
        (notification: { id: string }) => notification.id === lostAlert.id,
      );
      expect(clearedAlert.resolvedAt).toBeTruthy();

      // Resolving the SOS marks its notification resolved.
      const resolved = await request(baseUrl, 'DELETE', `/api/trips/${tripId}/sos`, owner.token);
      expect(resolved.response.status).toBe(200);
      expect(resolved.payload.resolved).toBe(true);
      const afterResolve = await request(baseUrl, 'GET', `/api/trips/${tripId}/notifications`, member.token);
      const resolvedAlert = afterResolve.payload.notifications.find(
        (notification: { id: string }) => notification.id === sosAlert.id,
      );
      expect(resolvedAlert.resolvedAt).toBeTruthy();
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      if (tripId) {
        await prisma.memberLocation.deleteMany({ where: { tripId } });
        await prisma.notification.deleteMany({ where: { tripId } });
        await prisma.outboxEvent.deleteMany({ where: { tripId } });
        await prisma.financialEntry.deleteMany({ where: { tripId } });
        await prisma.expense.deleteMany({ where: { tripId } });
        await prisma.trip.delete({ where: { id: tripId } });
      }
      for (const user of users) {
        await prisma.user.delete({ where: { id: user.id } });
      }
    }
  }, 60_000);
});

afterAll(async () => {
  await prisma.$disconnect();
});
