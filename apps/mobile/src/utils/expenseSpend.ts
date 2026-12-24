import type { TripExpense } from '../types/trips';
import { parseMoneyToMinor } from './money';

/**
 * Total the current user actually paid across every active transaction on the
 * trip. Shared expenses count only the portion recorded against the user as a
 * payer (converted to the trip's base currency when needed). A personal report
 * without any payer rows belongs to whoever created it.
 *
 * This number is computed on each phone for its own signed-in user and is
 * never sent to other members.
 */
export function calculateMyTotalSpent(expenses: TripExpense[], userId: string | undefined): number {
  if (!userId) return 0;
  return expenses.reduce((total, expense) => {
    if (expense.status !== 'ACTIVE') return total;

    const expenseMinor = parseMoneyToMinor(expense.amount);
    const baseMinor = parseMoneyToMinor(expense.convertedAmount ?? expense.amount);
    const payerMinor = expense.payers
      .filter((payer) => payer.userId === userId)
      .reduce((sum, payer) => sum + parseMoneyToMinor(payer.amount), 0);

    if (expense.payers.length > 0) {
      if (payerMinor <= 0) return total;
      // Payer amounts are in the expense currency; convertedAmount is in the
      // trip's base currency. Scale proportionally so mixed currencies add up.
      const converted = expenseMinor > 0
        ? Math.round((baseMinor * payerMinor) / expenseMinor)
        : payerMinor;
      return total + converted;
    }

    if (expense.expenseType === 'PERSONAL' && expense.createdByUserId === userId) {
      return total + baseMinor;
    }
    return total;
  }, 0);
}
