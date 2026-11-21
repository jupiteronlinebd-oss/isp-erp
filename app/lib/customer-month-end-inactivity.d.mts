type MonthEndDb = Pick<D1Database, "prepare" | "batch">;

export type MonthEndInactivityResult = {
  date_dhaka: string;
  period: string | null;
  checked: number;
  inactivated: number;
  batches: number;
  mode: "not_month_end" | "verified_snapshot";
};

export function runMonthEndCustomerInactivity(db: MonthEndDb, when: Date): Promise<MonthEndInactivityResult>;
