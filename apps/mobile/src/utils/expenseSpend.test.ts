import type { TripExpense } from '../types/trips';
import { calculateMyTotalSpent } from './expenseSpend';

function expense(overrides: Partial<TripExpense> = {}): TripExpense {
  return {
    id: 'expense-1',
    tripId: 'trip-1',
    title: 'Dinner',
    description: null,
    amount: '1000.00',
    currency: 'INR',
    convertedAmount: '1000.00',
    exchangeRate: null,
    category: 'Food',
    expenseType: 'GROUP',
    splitMethod: 'EQUAL',
    paymentMethod: 'UPI',
    date: '2026-12-02T10:00:00.000Z',
    createdByUserId: 'alex',
    status: 'ACTIVE',
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    payers: [
      {
        id: 'payer-1',
        expenseId: 'expense-1',
        userId: 'alex',
        amount: '1000.00',
        currency: 'INR',
        paymentStatus: 'SETTLED',
        isCashManagerDisbursement: false,
        paidAt: null,
      },
    ],
    allocations: [],
    ...overrides,
  };
}

describe('calculateMyTotalSpent', () => {
  it('sums what the viewer paid across public group and personal transactions', () => {
    const expenses = [
      expense(),
      expense({
        id: 'expense-2',
        title: 'Cab',
        amount: '500.00',
        convertedAmount: '500.00',
        payers: [
          {
            id: 'payer-2',
            expenseId: 'expense-2',
            userId: 'blake',
            amount: '500.00',
            currency: 'INR',
            paymentStatus: 'SETTLED',
            isCashManagerDisbursement: false,
            paidAt: null,
          },
        ],
      }),
      expense({
        id: 'expense-3',
        title: 'My coffee',
        expenseType: 'PERSONAL',
        amount: '150.00',
        convertedAmount: '150.00',
        payers: [],
      }),
      expense({
        id: 'expense-4',
        title: 'Reversed',
        status: 'REVERSED',
        amount: '900.00',
        convertedAmount: '900.00',
      }),
    ];

    expect(calculateMyTotalSpent(expenses, 'alex')).toBe(115000);
    expect(calculateMyTotalSpent(expenses, 'blake')).toBe(50000);
    expect(calculateMyTotalSpent(expenses, undefined)).toBe(0);
  });

  it('scales a payer share when the expense currency differs from the base currency', () => {
    const expenses = [
      expense({
        amount: '100.00',
        currency: 'USD',
        convertedAmount: '8300.00',
        payers: [
          {
            id: 'payer-1',
            expenseId: 'expense-1',
            userId: 'alex',
            amount: '40.00',
            currency: 'USD',
            paymentStatus: 'SETTLED',
            isCashManagerDisbursement: false,
            paidAt: null,
          },
          {
            id: 'payer-2',
            expenseId: 'expense-1',
            userId: 'blake',
            amount: '60.00',
            currency: 'USD',
            paymentStatus: 'SETTLED',
            isCashManagerDisbursement: false,
            paidAt: null,
          },
        ],
      }),
    ];

    expect(calculateMyTotalSpent(expenses, 'alex')).toBe(332000);
    expect(calculateMyTotalSpent(expenses, 'blake')).toBe(498000);
  });
});
