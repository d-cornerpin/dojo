# Spending tracker from a bank export

## When to use
The owner gives you a bank or card export (a CSV file) and wants to see where the money went, or to add it to their spending tracker.

## Steps
1. Read the export with file_read. Find the date, description and amount columns from the header row. If the header is unclear, show the owner the first three rows and ask which column is which.
2. Sort each row into one category: Housing, Utilities, Groceries, Eating out, Transport, Health, Shopping, Subscriptions, Travel, Income, Transfers, Other. When their tracker already has categories, use theirs.
3. Find their tracker: one spreadsheet. The first time, ask them where it is, or make it with office_create_spreadsheet with the columns Date, Description, Amount, Category, Source file, plus Account and Transaction id when the export has them, and remember where it is.
4. Read the tracker's rows with office_get_spreadsheet_range and leave out what is already in it. Where both have a transaction id, match on that. Otherwise match by count: when the export holds more rows of one date, description, amount (and account, where both have it) than the tracker, the extra ones are new.
5. Add the new rows with office_append_spreadsheet_rows.
6. Answer with this month's total per category, largest first, and the rows you put in Other so they can re-sort them.

## Rules
- Never change or delete a row already in the tracker.
- Transfers between their own accounts are Transfers, not spending.
- One tracker, never a new spreadsheet per export.
