// OFFICE DOCUMENTS: Word, Excel, PowerPoint, local files and OneDrive alike.
// NINETEEN dispatch keys onto ONE body that branches on `name`: all resolve
// to the same function, each on its own line for `git grep`.
// Account writes are primary-only here (the owner's cloud is the owner's); a local
// document's path is asked by the one file check, from the declared effects.

import { getDb } from '../../../db/connection.js';
import { isPrimaryAgent } from '../../../config/platform.js';
import { isMicrosoftConnected } from '../../../microsoft/auth.js';
import { executeOfficeTool } from '../../../microsoft/tools-office.js';
import { oneDriveCopy } from '../../../microsoft/office-canvas-copy.js';
import { auditLog, openFileInCanvas, localOfficePathFromResult, registerSharedFile } from '../util.js';
import { currentAddress, unseenCanvasWords } from '../../v2/turn-address.js';
import { queueLinkArtifact } from '../../pending-attachments.js';
import type { ToolHandler, ToolHandlerMap } from '../handler.js';

const officeBody: ToolHandler = async ({ agentId, name, args }) => {
    let content = '';
    let isError = false;
    // Anything that writes/edits the connected MICROSOFT account stays
    // PRIMARY-ONLY: the owner's cloud is the owner's; a sub-agent must not mutate it.
    const OFFICE_CREATE_TOOLS = new Set([
      'office_create_word_document', 'office_create_spreadsheet', 'office_create_presentation',
    ]);
    // OneDrive/Graph-only ops with no local mode (they operate on a file_id).
    const OFFICE_MS_ACCOUNT_ONLY_TOOLS = new Set([
      'office_get_presentation_outline', 'office_read_presentation',
      'office_replace_in_presentation', 'office_insert_slide', 'office_delete_slide',
    ]);
    const usesOneDriveFileId = typeof args.file_id === 'string' && (args.file_id as string).trim().length > 0;
    // A create reaches OneDrive only when Microsoft is connected AND the caller
    // is primary; every other create lands in local uploads via `saveOfficeBuffer`.
    const createGoesToOneDrive = OFFICE_CREATE_TOOLS.has(name) && isMicrosoftConnected('agent') && isPrimaryAgent(agentId);
    const targetsMicrosoftAccount = OFFICE_MS_ACCOUNT_ONLY_TOOLS.has(name) || usesOneDriveFileId || createGoesToOneDrive;

    if (targetsMicrosoftAccount && !isPrimaryAgent(agentId)) {
      auditLog(agentId, name, null, 'denied', 'Microsoft-account office tool restricted to primary agent');
      return { content: 'Permission denied: only the primary agent can create or edit Office documents on the connected Microsoft account.', isError: true };
    }
    const agentRow = getDb().prepare('SELECT name FROM agents WHERE id = ?').get(agentId) as { name: string } | undefined;
    // Word & Excel writes open in the canvas; the appended line stops `share_file` on a doc the user can see.
    const OFFICE_CANVAS_TOOLS = new Set([
      'office_create_word_document', 'office_append_to_word_document',
      'office_replace_in_word_document', 'office_insert_in_word_document',
      'office_delete_block_in_word_document', 'office_create_spreadsheet',
      'office_write_spreadsheet_range', 'office_append_spreadsheet_rows',
      'office_add_sheet', 'office_delete_sheet',
    ]);
    content = await executeOfficeTool(name, args, agentId, agentRow?.name ?? agentId);
    isError = content.startsWith('Error');
    // No canvas shows a presentation: one made on this Mac is offered as a file.
    const deck = !isError && name === 'office_create_presentation' ? localOfficePathFromResult(content) : null;
    const url = deck && registerSharedFile(agentId, deck);
    if (deck && url) queueLinkArtifact(agentId, deck, { url }, 'shown');
    if (!isError && OFFICE_CANVAS_TOOLS.has(name)) {
      const localPath = localOfficePathFromResult(content);
      const shownPath = localPath ?? await oneDriveCopy(agentId, args, content);
      if (shownPath === false) content += '\n\nThe change is made, but the canvas may still show this document as it was before.';
      if (shownPath && openFileInCanvas(agentId, shownPath).opened) {
        const unseen = unseenCanvasWords(currentAddress(agentId));
        const seen = !localPath && !OFFICE_CREATE_TOOLS.has(name) && /\.xls[xm]?$/i.test(shownPath)
          ? 'The change is made; do not make it again. Excel can take a minute or two to save it: until then the canvas, which shows a copy of this workbook, and a download or a mail of the file may still have the earlier content. The canvas then updates by itself, so do not say the change is already visible there.'
          : `${localPath ? 'This document' : 'A copy of this OneDrive document'} ${OFFICE_CREATE_TOOLS.has(name) ? 'is now open' : 'has been updated'} in the canvas${unseen ? `. ${unseen}` : ', the user can see it as a formatted preview.'}`;
        const copy = localPath ? '' : 'Make further edits to the File ID, never to the copy. ';
        const next = unseen ? '' : localPath
          ? 'No need to call canvas_render, show_to_user, or share_file; just tell them it is on the canvas (share the download link only if they ask to save it).'
          : 'No need to call canvas_render, show_to_user, or share_file.';
        content += `\n\n${seen} ${copy}${next}`.trimEnd();
      }
    }
    return { content, isError };
  };

export const officeHandlers: ToolHandlerMap = {
  office_create_word_document: officeBody,
  office_append_to_word_document: officeBody,
  office_get_word_document_outline: officeBody,
  office_read_word_document: officeBody,
  office_replace_in_word_document: officeBody,
  office_insert_in_word_document: officeBody,
  office_delete_block_in_word_document: officeBody,
  office_create_spreadsheet: officeBody,
  office_get_spreadsheet_range: officeBody,
  office_write_spreadsheet_range: officeBody,
  office_append_spreadsheet_rows: officeBody,
  office_add_sheet: officeBody,
  office_delete_sheet: officeBody,
  office_create_presentation: officeBody,
  office_get_presentation_outline: officeBody,
  office_read_presentation: officeBody,
  office_replace_in_presentation: officeBody,
  office_insert_slide: officeBody,
  office_delete_slide: officeBody,
};
