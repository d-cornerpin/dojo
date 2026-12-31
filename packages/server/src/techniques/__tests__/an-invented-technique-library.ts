// Invented procedures for the technique search tests. Each row: id, name, description, tags.
export const TARGETS: Array<[string, string, string, string[]]> = [
  ['daily-brief', 'Daily brief', "Gathers the day's schedule, clashes, prep, urgent mail and open work first, then writes one brief in a fixed order, spoken when asked.", ['brief', 'routine']],
  ['fill-in-a-form', 'Fill in a form from an email', 'Saves a PDF form from an email, fills what is known, asks the owner once for the rest, and returns or sends the filled form.', ['forms', 'pdf', 'email']],
  ['spending-tracker', 'Spending tracker from a bank export', 'Sorts a bank or card export into categories and adds only new rows to one spending spreadsheet, then reports the totals.', ['money', 'spreadsheet']],
  ['supplier-invoices', 'File supplier invoices', 'Finds supplier invoices in the mailbox, names each PDF by date and supplier, and files it in the right month folder.', ['invoices', 'email']],
  ['chase-late-payments', 'Chase late payments', 'Lists customers whose bills are overdue and drafts one polite reminder for each, never sending without a yes.', ['money', 'customers']],
  ['weekly-newsletter', 'Weekly newsletter', 'Collects the week\'s news, writes the newsletter in the house style and lays it out for the mailing tool.', ['writing', 'marketing']],
  ['holiday-planner', 'Plan a family holiday', 'Compares travel dates, flights and places to stay within a budget and writes a day-by-day plan.', ['travel']],
  ['meeting-minutes', 'Write up meeting minutes', 'Turns a recording or transcript into decisions, actions and owners, and files the minutes.', ['meetings']],
  ['form-submissions', 'Count form submissions', 'Finds every submission of a web form by its stable label in the mailbox and counts them by day, refunds left out.', ['forms', 'reports']],
  ['form-submissions-refunds', 'Count form submissions with refunds', 'Finds every submission of a web form by its stable label in the mailbox and counts them by day, refunds included.', ['forms', 'reports']],
];
// [target id, what a weak model types as the search, how close it is]
export const QUERIES: Array<[string, string, string]> = [
  ['daily-brief', 'daily-brief', 'id'], ['supplier-invoices', 'File supplier invoices', 'name'], ['chase-late-payments', 'CHASE LATE PAYMENTS', 'name'],
  ['holiday-planner', 'travel', 'tag'], ['meeting-minutes', 'minutes', 'word'], ['spending-tracker', 'spending', 'word'],
  ['supplier-invoices', 'invoice filing', 'loose words'], ['supplier-invoices', 'invoices supplier', 'loose words'], ['chase-late-payments', 'overdue customers', 'loose words'],
  ['spending-tracker', 'bank export spreadsheet', 'loose words'], ['weekly-newsletter', 'write the newsletter for this week', 'loose words'],
  ['meeting-minutes', 'meeting transcript actions', 'loose words'], ['form-submissions', 'count submissions of the web form', 'loose words'],
  ['fill-in-a-form', 'fill PDF form', 'loose words'], ['holiday-planner', 'family trip plan flights', 'loose words'], ['daily-brief', 'morning brief schedule', 'loose words'],
  ['chase-late-payments', 'unpaid bills reminder', 'other words'], ['holiday-planner', 'vacation', 'other words'], ['meeting-minutes', 'summarise a call', 'other words'],
];
export const ABSENT = ['repair the dishwasher', 'zebra', '%', '_'];
const TOPICS = ['garden', 'stock', 'payroll', 'recipe', 'printer', 'backup', 'photo', 'school', 'car', 'insurance'];
const ACTS = ['check', 'sort', 'update', 'archive', 'compare', 'prepare', 'publish'];
export function filler(n: number): Array<[string, string, string, string[]]> {
  return Array.from({ length: n }, (_, i) => {
    const t = TOPICS[i % 10], a = ACTS[i % 7], k = String(i).padStart(4, '0');
    return [`${a}-${t}-${k}`, `${a[0].toUpperCase() + a.slice(1)} the ${t} list ${k}`, `Opens the ${t} list, makes the usual ${a} pass and reports what changed since the last week.`, [t]];
  });
}
