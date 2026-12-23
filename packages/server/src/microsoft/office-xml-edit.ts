// Reading and editing stored Word and PowerPoint files as XML: .docx and .pptx are ZIP archives of XML,
// unzipped with JSZip, modified and re-zipped. The tool handlers that serve the calls stay in tools-office.ts.

import JSZip from 'jszip';

/**
 * Split a Word document.xml into prefix (before the body open), body inner XML, and suffix (closing tag,
 * sectPr, closing document), so paragraphs can be spliced in without disturbing section properties (page
 * size, margins).
 */
export function splitDocumentXml(documentXml: string): { prefix: string; bodyInner: string; suffix: string } {
  const bodyOpenMatch = documentXml.match(/<w:body[^>]*>/);
  const bodyCloseIdx = documentXml.lastIndexOf('</w:body>');
  if (!bodyOpenMatch || bodyCloseIdx === -1) {
    throw new Error('Malformed document.xml: missing <w:body> markers');
  }
  const bodyOpenEnd = bodyOpenMatch.index! + bodyOpenMatch[0].length;
  // Section properties (sectPr) live as the LAST child of body. Preserve them
  // by treating from the first sectPr we find at end-of-body forward as suffix.
  // Tolerant of presence/absence of sectPr.
  const sectPrMatch = documentXml.slice(bodyOpenEnd, bodyCloseIdx).match(/<w:sectPr\b[\s\S]*$/);
  const bodyInnerEnd = sectPrMatch ? bodyOpenEnd + sectPrMatch.index! : bodyCloseIdx;
  return {
    prefix: documentXml.slice(0, bodyOpenEnd),
    bodyInner: documentXml.slice(bodyOpenEnd, bodyInnerEnd),
    suffix: documentXml.slice(bodyInnerEnd),
  };
}

/**
 * Split the body inner XML into a list of top-level block tokens. Every child element is a
 * block (w:p, w:tbl, w:sdt, bookmarks, ...), as raw XML; joining the list gives the body.
 */
export function parseBodyBlocks(bodyInner: string): string[] {
  const blocks: string[] = [];
  const tagRe = /<(\/?)([\w.:-]+)([^>]*?)(\/?)>/g;
  let i = 0;
  while (i < bodyInner.length) {
    const wsMatch = bodyInner.slice(i).match(/^\s+/);
    if (wsMatch) { i += wsMatch[0].length; continue; }
    tagRe.lastIndex = i;
    const open = tagRe.exec(bodyInner);
    // Text we can't read as a tag becomes one last block rather than ending the scan.
    if (!open || open.index !== i) { blocks.push(bodyInner.slice(i)); break; }
    // A self-closing tag is the whole block; otherwise run to the SAME-name close matching THIS open.
    let depth = open[4] ? 0 : 1, end = open[4] ? open.index + open[0].length : bodyInner.length, m: RegExpExecArray | null;
    while (depth > 0 && (m = tagRe.exec(bodyInner)) !== null) {
      if (m[2] !== open[2]) continue;
      if (m[1]) { if (--depth === 0) end = m.index + m[0].length; }
      else if (!m[4]) depth++;
    }
    blocks.push(bodyInner.slice(i, end)); i = end;
  }
  return blocks;
}

/** Short text preview of a `<w:p>` block: its <w:t> runs joined, empty when there are none. */
export function paragraphPreview(blockXml: string): { text: string; isHeading: boolean; level?: number } {
  // Match all <w:t>...</w:t> contents (handles xml:space="preserve" too)
  const texts: string[] = [];
  const textRe = /<w:t[^>]*>([^<]*)<\/w:t>/g;
  let m: RegExpExecArray | null;
  while ((m = textRe.exec(blockXml)) !== null) texts.push(m[1]);
  const text = xmlUnescape(texts.join('')).trim();
  // Detect heading via pStyle. Headings use Heading1/Heading2/Heading3.
  const headingMatch = blockXml.match(/<w:pStyle w:val="Heading(\d)"\/?>/);
  return {
    text,
    isHeading: !!headingMatch,
    level: headingMatch ? parseInt(headingMatch[1], 10) : undefined,
  };
}

/** Full text of a `<w:tbl>` block as rows of cell text, for office_read_word_document. */
export function extractTableText(blockXml: string): string[][] {
  const rows: string[][] = [];
  const rowRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
  let rowM: RegExpExecArray | null;
  while ((rowM = rowRe.exec(blockXml)) !== null) {
    const rowInner = rowM[1];
    const cells: string[] = [];
    const cellRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
    let cellM: RegExpExecArray | null;
    while ((cellM = cellRe.exec(rowInner)) !== null) {
      const cellInner = cellM[1];
      const texts: string[] = [];
      const tRe = /<w:t[^>]*>([^<]*)<\/w:t>/g;
      let tM: RegExpExecArray | null;
      while ((tM = tRe.exec(cellInner)) !== null) texts.push(tM[1]);
      cells.push(xmlUnescape(texts.join('')).trim());
    }
    rows.push(cells);
  }
  return rows;
}

/** Slide text from slide XML, split into title (the ctrTitle or title placeholder shape) and body
 *  (all else), for office_read_presentation. */
export function extractSlideText(slideXml: string): { title: string; body: string[] } {
  // Title shape: find a <p:sp> shape that contains a placeholder of type
  // ctrTitle or title. Use \b after `sp` so we don't accidentally match
  // <p:spTree> (a wrapper element, not a shape).
  const titleSpMatch = slideXml.match(/<p:sp\b[^>]*>[\s\S]*?<p:ph[^>]*type="(?:ctrTitle|title)"[^>]*\/?>([\s\S]*?)<\/p:sp>/);
  const titleScope = titleSpMatch ? titleSpMatch[0] : '';
  const titleTexts: string[] = [];
  if (titleScope) {
    const re = /<a:t[^>]*>([^<]*)<\/a:t>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(titleScope)) !== null) titleTexts.push(m[1]);
  }
  const title = xmlUnescape(titleTexts.join('')).trim();
  // Body: walk each shape, extract its text. Skip the title shape if found.
  const body: string[] = [];
  const spRe = /<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g;
  let spM: RegExpExecArray | null;
  while ((spM = spRe.exec(slideXml)) !== null) {
    const spXml = spM[0];
    if (titleSpMatch && spXml === titleSpMatch[0]) continue;
    // For body, extract paragraphs (<a:p>) so each line becomes its own entry.
    const paraRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
    let paraM: RegExpExecArray | null;
    while ((paraM = paraRe.exec(spXml)) !== null) {
      const paraInner = paraM[1];
      const texts: string[] = [];
      const tRe = /<a:t[^>]*>([^<]*)<\/a:t>/g;
      let tM: RegExpExecArray | null;
      while ((tM = tRe.exec(paraInner)) !== null) texts.push(tM[1]);
      const line = xmlUnescape(texts.join('')).trim();
      if (line) body.push(line);
    }
  }
  return { title, body };
}

/** Open a .docx buffer, replace document.xml with the given string, and return the repacked buffer.
 *  All other parts of the archive are kept. */
export async function rewriteDocumentXml(buffer: Buffer, newDocumentXml: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  zip.file('word/document.xml', newDocumentXml);
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

/** Escape a string for safe insertion into XML attribute or text content. */
export function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/**
 * Decode the five XML entities `xmlEscape` produces, in one pass with `&amp;`
 * first so `&amp;lt;` decodes once to the text `&lt;` rather than to `<`.
 */
function xmlUnescape(s: string): string {
  return s.replace(/&(?:amp|lt|gt|quot|apos);/g, (m) => m === '&amp;' ? '&' : m === '&lt;' ? '<' : m === '&gt;' ? '>' : m === '&quot;' ? '"' : "'");
}

/**
 * Find/replace text inside text elements (`<w:t>` in Word, `<a:t>` in
 * PowerPoint). Each node's inner text is decoded from XML entities, matched
 * against the find, and re-escaped on write-back, so a find holding `&`, `<`,
 * `>` or a stored apostrophe matches what the owner typed. A node that matches
 * nothing is kept byte-for-byte; the find stays within one text run.
 */
function replaceTextInXml(xml: string, tag: string, find: string, replaceWith: string): { newXml: string; replacements: number } {
  if (!find) return { newXml: xml, replacements: 0 };
  let replacements = 0;
  const escapedFind = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nodeRe = new RegExp(`<${tag}([^>]*)>([^<]*)<\\/${tag}>`, 'g');
  const newXml = xml.replace(nodeRe, (full, attrs, inner) => {
    const decoded = xmlUnescape(inner);
    const replaced = decoded.replace(new RegExp(escapedFind, 'g'), () => { replacements++; return replaceWith; });
    if (replaced === decoded) return full;
    return `<${tag}${attrs}>${xmlEscape(replaced)}</${tag}>`;
  });
  return { newXml, replacements };
}

export function replaceTextInDocumentXml(documentXml: string, find: string, replaceWith: string): { newXml: string; replacements: number } {
  return replaceTextInXml(documentXml, 'w:t', find, replaceWith);
}

export function replaceTextInSlideXml(slideXml: string, find: string, replaceWith: string): { newXml: string; replacements: number } {
  return replaceTextInXml(slideXml, 'a:t', find, replaceWith);
}

/**
 * Ordered slide XML file names of a pptx zip: presentation.xml.rels maps relationship ids to files and
 * presentation.xml gives the slide order.
 */
export async function getSlideOrder(zip: JSZip): Promise<Array<{ rId: string; file: string }>> {
  const relsFile = zip.file('ppt/_rels/presentation.xml.rels');
  const presFile = zip.file('ppt/presentation.xml');
  if (!relsFile || !presFile) throw new Error('Malformed pptx: missing presentation.xml or its rels');
  const relsXml = await relsFile.async('string');
  const presXml = await presFile.async('string');

  // Build rId → target map for relationships that point at slides
  const relMap = new Map<string, string>();
  const relRe = /<Relationship\s+([^>]*?)\/>/g;
  let m: RegExpExecArray | null;
  while ((m = relRe.exec(relsXml)) !== null) {
    const attrs = m[1];
    const idMatch = attrs.match(/Id="([^"]+)"/);
    const typeMatch = attrs.match(/Type="([^"]+)"/);
    const targetMatch = attrs.match(/Target="([^"]+)"/);
    if (idMatch && typeMatch && targetMatch && typeMatch[1].endsWith('/slide')) {
      relMap.set(idMatch[1], targetMatch[1]);
    }
  }
  // Read order from <p:sldIdLst><p:sldId r:id="rIdN"/>…</p:sldIdLst>
  const order: Array<{ rId: string; file: string }> = [];
  const slideIdRe = /<p:sldId[^>]*\sr:id="([^"]+)"[^>]*\/?>/g;
  while ((m = slideIdRe.exec(presXml)) !== null) {
    const rId = m[1];
    const target = relMap.get(rId);
    if (target) {
      // Target is relative to ppt/, e.g. "slides/slide1.xml" → "ppt/slides/slide1.xml"
      const file = target.startsWith('/') ? target.slice(1) : `ppt/${target}`;
      order.push({ rId, file });
    }
  }
  return order;
}

/** A slide's title: the first <a:t> in a "title" or "ctrTitle" placeholder, else the first anywhere. */
export function slideTitleFromXml(slideXml: string): string {
  // Title placeholder shape first; \b after `sp` avoids matching <p:spTree> (the wrapper).
  const titleSpMatch = slideXml.match(/<p:sp\b[^>]*>[\s\S]*?<p:ph[^>]*type="(?:ctrTitle|title)"[^>]*\/?>([\s\S]*?)<\/p:sp>/);
  const searchScope = titleSpMatch ? titleSpMatch[0] : slideXml;
  const texts: string[] = [];
  const re = /<a:t[^>]*>([^<]*)<\/a:t>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(searchScope)) !== null) texts.push(m[1]);
  return texts.join('').trim();
}
