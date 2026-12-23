SELECT SUM(balance)::bigint AS ledger_total, COUNT(*)::int AS accounts FROM accounts
