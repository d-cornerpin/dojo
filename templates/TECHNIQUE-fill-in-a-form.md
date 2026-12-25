# Fill in a form from an email

## When to use
The owner asks you to fill in a form (school, insurance, tax, sign-up) that came as a PDF attached to an email.

## Steps
1. Save the attachment with gmail_read_attachment (Gmail) or outlook_download_attachment (Outlook). Note where it was saved.
2. Read the form's fields with pdf_get_info. If it lists no fillable fields, read the text with pdf_read. Tell the owner it cannot be filled automatically and offer to list the questions it asks; call it a scan only when pdf_read returns no text.
3. For each field, find the answer in what you know about the owner: their profile, your memory, earlier forms. Note where each answer came from.
4. Ask the owner in one message, as a numbered list, for every field you could not answer from a source. Never guess a date, a number, a signature or an identity detail.
5. Fill the form with pdf_fill_form.
6. If the owner asked you to send it, reply to the original email with the filled PDF attached, using gmail_reply or outlook_reply. Otherwise give them the filled file and a short list of the values you filled.

## Rules
- A field you are unsure of is a question in step 4, not a guess.
- Keep the original attachment unchanged; fill a copy.
