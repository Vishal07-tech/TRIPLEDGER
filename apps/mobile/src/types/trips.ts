export type TripStatus =
  | 'ACTIVE'
  | 'CLOSING'
  | 'EXPENSE_REVIEW'
  | 'SETTLEMENT_PLANNED'
  | 'PAYMENTS_PENDING'
  | 'PARTIALLY_SETTLED'
  | 'FULLY_SETTLED'
  | 'TRIP_CLOSED';

export type TripRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';

export type ExpensePurpose = 'PERSONAL' | 'GROUP';
export type ExpenseSplitMethod = 'EQUAL' | 'EXACT' | 'PERCENTAGE' | 'WEIGHTED';
export type ExpensePaymentMethod = 'UPI' | 'CASH';

export type TripMember = {
  id: string;
  tripId: string;
  userId: string;
  role: TripRole;
  joinedAt: string;
  isActive: boolean;
  budgetLimit: string | null;
  user: {
    id: string;
    fullName: string;
    email: string;
  };
};

export type TripSettings = {
  id: string;
  tripId: string;
  allowMemberExpenseEdit: boolean;
  requireLocationConfirmation: boolean;
  allowPublicJoin: boolean;
  createdAt: string;
  updatedAt: string;
};

export type Trip = {
  id: string;
  name: string;
  description: string | null;
  startDate: string | null;
  endDate: string | null;
  baseCurrency: string;
  status: TripStatus;
  joinCode: string | null;
  cashManagerUserId: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  members: TripMember[];
  settings: TripSettings | null;
};

export type CreateTripSettingsInput = {
  allowMemberExpenseEdit?: boolean;
  requireLocationConfirmation?: boolean;
  allowPublicJoin?: boolean;
};

export type CreateTripInput = {
  name: string;
  description?: string;
  baseCurrency: string;
  startDate?: string;
  endDate?: string;
  settings?: CreateTripSettingsInput;
};

export type ExpensePayer = {
  id: string;
  expenseId: string;
  userId: string;
  amount: string;
  currency: string;
  paymentStatus: string;
  isCashManagerDisbursement: boolean;
  paidAt: string | null;
};

export type ExpenseAllocation = {
  id: string;
  expenseId: string;
  userId: string;
  allocatedAmount: string;
  percentage: string | null;
  weight: string | null;
  isManual: boolean;
};

export type TripExpense = {
  id: string;
  tripId: string;
  title: string;
  description: string | null;
  amount: string;
  currency: string;
  convertedAmount: string | null;
  exchangeRate: string | null;
  category: string;
  expenseType: ExpensePurpose;
  splitMethod: ExpenseSplitMethod;
  paymentMethod: ExpensePaymentMethod;
  date: string;
  createdByUserId: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  payers: ExpensePayer[];
  allocations: ExpenseAllocation[];
};

export type TripBalanceMember = {
  userId: string;
  fullName: string;
  isActive: boolean;
  recordedAdvances: string;
  responsibility: string;
  netBalance: string;
};

export type TripBalances = {
  currency: string;
  totalExpenses: string;
  members: TripBalanceMember[];
};

export type TripLocationMember = {
  userId: string;
  fullName: string;
  isActive: boolean;
  isSharing: boolean;
  /** Sharing stopped, but the last spot is kept on purpose for a while. */
  isRetained: boolean;
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  /** When the phone itself recorded the position. */
  lastSeenAt: string | null;
  keepUntil: string | null;
  updatedAt: string | null;
  sosAt: string | null;
  sosNote: string | null;
  lostAt: string | null;
  lostByUserId: string | null;
  lostNote: string | null;
};

export type TripLocations = {
  members: TripLocationMember[];
  refreshAfterSeconds: number;
};

export type ShareLocationInput = {
  latitude: number;
  longitude: number;
  accuracyMeters?: number;
  capturedAt?: string;
};

export type RaiseSosInput = {
  latitude?: number;
  longitude?: number;
  note?: string;
};

export type ReportLostInput = {
  /** Defaults to the caller when omitted. */
  userId?: string;
  note?: string;
};

export type TripNotificationType =
  | 'SOS_ALERT'
  | 'LOST_PHONE_REPORTED'
  | 'MEMBER_JOINED'
  | 'EXPENSE_CREATED'
  | 'EXPENSE_UPDATED'
  | 'PAYMENT_CONFIRMED'
  | 'SETTLEMENT_DISPUTED'
  | 'PAYMENT_DISPUTE_RESOLVED'
  | 'PAYMENT_REFUNDED'
  | 'TRIP_CLOSED';

export type TripNotification = {
  id: string;
  type: TripNotificationType;
  title: string;
  message: string;
  metadata: unknown;
  isRead: boolean;
  resolvedAt: string | null;
  createdAt: string;
};

export type TripNotificationsPage = {
  notifications: TripNotification[];
  unreadCount: number;
  nextCursor: string | null;
};

export type CreateExpenseInput = {
  title: string;
  amount: string;
  currency: string;
  category: string;
  expenseType: ExpensePurpose;
  splitMethod: ExpenseSplitMethod;
  paymentMethod: ExpensePaymentMethod;
  date: string;
  responsibleUserId?: string;
  splits?: Array<{ userId: string }>;
  payers: Array<{ userId: string; amount: string }>;
};
