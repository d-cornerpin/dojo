import { Note } from '../ui';

/** Stands above a field for the Mac's password: on a page served over plain http, says that it is not protected on its way. */
export const InsecurePageNote = () => window.isSecureContext ? null : (
  <Note kind="warn">
    This page is not secure, so what you type here crosses your network unprotected. To save it safely, open the
    Dojo on the Mac itself (localhost) or through its secure (https) address.
  </Note>
);
