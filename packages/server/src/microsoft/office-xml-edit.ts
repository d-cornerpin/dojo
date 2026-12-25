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
  // The document's own sectPr is the last child of body and goes with the suffix; a section break's sectPr
  // sits inside its paragraph and stays where it is.
  const body = documentXml.slice(bodyOpenEnd, bodyCloseIdx);
  const last = parseBodyBlocks(body).at(-1) ?? '';
  const bodyInnerEnd = last.startsWith('<w:sectPr') ? bodyOpenEnd + body.lastIndexOf(last) : bodyCloseIdx;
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

/** Full text of a Word `<w:tbl>` or slide `<a:tbl>` block as rows of cell text. */
export function extractTableText(blockXml: string): string[][] {
  const rows: string[][] = [];
  const rowRe = /<[wa]:tr\b[^>]*>([\s\S]*?)<\/[wa]:tr>/g;
  let rowM: RegExpExecArray | null;
  while ((rowM = rowRe.exec(blockXml)) !== null) {
    const rowInner = rowM[1];
    const cells: string[] = [];
    const cellRe = /<[wa]:tc\b[^>]*>([\s\S]*?)<\/[wa]:tc>/g;
    let cellM: RegExpExecArray | null;
    while ((cellM = cellRe.exec(rowInner)) !== null) {
      // A cell's paragraphs are separate lines; a space keeps them apart on the row's one line.
      const paragraphs = cellM[1].split(/<\/[wa]:p>/)
        .map((p) => xmlUnescape([...p.matchAll(/<[wa]:t[^>]*>([^<]*)<\/[wa]:t>/g)].map((t) => t[1]).join('')).trim());
      cells.push(paragraphs.filter(Boolean).join(' '));
    }
    rows.push(cells);
  }
  return rows;
}

/** The joined, unescaped text of a piece of slide XML. */
function slideText(xml: string): string {
  return xmlUnescape([...xml.matchAll(/<a:t[^>]*>([^<]*)<\/a:t>/g)].map((m) => m[1]).join('')).trim();
}

/** The non-empty lines (`<a:p>`) of a shape. */
function slideLines(shapeXml: string): string[] {
  return (shapeXml.match(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g) ?? []).map(slideText).filter(Boolean);
}

/** A slide's shapes, its title placeholder shape if it has one, and its title: that shape's text, else
 *  the first line on the slide. `\b` keeps <p:spTree> (the wrapper) from matching as a shape. */
function slideShapes(slideXml: string): { shapes: string[]; titleShape?: string; title: string } {
  const shapes: string[] = slideXml.match(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g) ?? [];
  const titleShape = shapes.find((sp) => /<p:ph[^>]*type="(?:ctrTitle|title)"/.test(sp));
  return { shapes, titleShape, title: titleShape ? slideText(titleShape) : shapes.flatMap(slideLines)[0] ?? '' };
}

/** Slide text from slide XML, split into title and body (every shape but the title placeholder, then each
 *  table, one line a row), for office_read_presentation. */
export function extractSlideText(slideXml: string): { title: string; body: string[] } {
  const { shapes, titleShape, title } = slideShapes(slideXml);
  const rows = (slideXml.match(/<a:tbl>[\s\S]*?<\/a:tbl>/g) ?? []).flatMap(extractTableText);
  const tableLines = rows.filter((cells) => cells.some(Boolean)).map((cells) => cells.join(' | '));
  return { title, body: [...shapes.filter((sp) => sp !== titleShape).flatMap(slideLines), ...tableLines] };
}

/** Replace document.xml in an open .docx and return the repacked buffer. All other parts of the archive
 *  are kept. */
export async function rewriteDocumentXml(zip: JSZip, newDocumentXml: string): Promise<Buffer> {
  zip.file('word/document.xml', newDocumentXml);
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

const XML_PART = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

async function partText(zip: JSZip, name: string): Promise<string | undefined> {
  return zip.file(name)?.async('string');
}

/** Copies the numbering definitions the lists in `xml` use into `target` under unused ids, and answers the XML
 *  pointing at them. `declare` adds the numbering part to a target that has none. */
async function adoptLists(target: JSZip, donor: JSZip, xml: string, declare: () => void): Promise<string> {
  const listIds = new Set([...xml.matchAll(/<w:numId w:val="(\d+)"/g)].map((m) => m[1]));
  if (listIds.size === 0) return xml;
  const donorNumbering = (await partText(donor, 'word/numbering.xml'))!;
  let numbering = await partText(target, 'word/numbering.xml');
  if (numbering === undefined) {
    numbering = donorNumbering.replace(/<w:abstractNum [\s\S]*(?=<\/w:numbering>)/, '');
    declare();
  }
  const highest = (re: RegExp): number => Math.max(0, ...[...numbering!.matchAll(re)].map((m) => Number(m[1])));
  let numId = highest(/<w:num [^>]*w:numId="(\d+)"/g);
  let abstractId = highest(/w:abstractNumId="(\d+)"/g);
  const newIds = new Map<string, number>();
  let abstracts = '';
  let nums = '';
  for (const oldId of listIds) {
    const num = new RegExp(`<w:num w:numId="${oldId}"[\\s\\S]*?</w:num>`).exec(donorNumbering)![0];
    const oldAbstract = /<w:abstractNumId w:val="(\d+)"/.exec(num)![1];
    const definition = new RegExp(`<w:abstractNum w:abstractNumId="${oldAbstract}"[\\s\\S]*?</w:abstractNum>`).exec(donorNumbering)![0];
    newIds.set(oldId, ++numId);
    // The w15 attributes are dropped: the target may not declare that namespace.
    abstracts += definition.replace(/ w15:\w+="[^"]*"/g, '').replace(`w:abstractNumId="${oldAbstract}"`, `w:abstractNumId="${++abstractId}"`);
    nums += num.replace(`w:numId="${oldId}"`, `w:numId="${numId}"`).replace(`<w:abstractNumId w:val="${oldAbstract}"`, `<w:abstractNumId w:val="${abstractId}"`);
  }
  // Every abstractNum stands before the first num.
  numbering = numbering.replace(/<w:numbering\b[^>]*\/>/, (empty) => `${empty.slice(0, -2)}></w:numbering>`);
  const firstNum = numbering.search(/<w:num |<w:numIdMacAtCleanup|<\/w:numbering>/);
  numbering = numbering.slice(0, firstNum) + abstracts + numbering.slice(firstNum);
  target.file('word/numbering.xml', numbering.replace(/(<w:numIdMacAtCleanup[^>]*>)?<\/w:numbering>/, (end) => nums + end));
  return xml.replace(/(<w:numId w:val=")(\d+)/g, (_m, open, oldId) => `${open}${newIds.get(oldId)}`);
}

/**
 * The body XML of a rendered .docx, made ready to splice into `target`: the pictures and links it refers to
 * are copied across under new relationship ids, its lists get numbering definitions under unused ids, and
 * its drawing, bookmark and revision ids are moved past the target's. A footnote reference is refused,
 * because there is no footnote text to carry.
 */
export async function adoptBody(target: JSZip, rendered: Buffer): Promise<string> {
  const donor = await JSZip.loadAsync(rendered);
  let { bodyInner: xml } = splitDocumentXml((await partText(donor, 'word/document.xml'))!);
  if (xml.includes('<w:footnoteReference')) {
    throw new Error('a footnote cannot be added to an existing document; write the note into the text instead.');
  }
  const relsName = 'word/_rels/document.xml.rels';
  const donorRels = (await partText(donor, relsName))!;
  let rels = (await partText(target, relsName))
    ?? '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  let types = (await partText(target, '[Content_Types].xml'))!;
  let relNumber = 0;
  const addRel = (relationship: (id: string) => string): string => {
    do relNumber++; while (rels.includes(`Id="rIdAdded${relNumber}"`));
    rels = rels.replace('</Relationships>', `${relationship(`rIdAdded${relNumber}`)}</Relationships>`);
    return `rIdAdded${relNumber}`;
  };
  const addType = (present: string, entry: string): void => {
    if (!types.includes(present)) types = types.replace('</Types>', `${entry}</Types>`);
  };

  for (const oldId of new Set([...xml.matchAll(/r:(?:id|embed)="([^"]+)"/g)].map((m) => m[1]))) {
    const rel = donorRels.match(/<Relationship [^>]*\/>/g)!.find((r) => r.includes(`Id="${oldId}"`))!;
    const newId = addRel((id) => rel.replace(`Id="${oldId}"`, `Id="${id}"`));
    xml = xml.replaceAll(`"${oldId}"`, `"${newId}"`);
    const media = /Target="(media\/[^"]+)"/.exec(rel)?.[1];
    if (!media) continue;
    target.file(`word/${media}`, await donor.file(`word/${media}`)!.async('nodebuffer'));
    const ext = media.slice(media.lastIndexOf('.') + 1);
    const mime = ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    addType(`Extension="${ext}"`, `<Default Extension="${ext}" ContentType="${mime}"/>`);
  }

  xml = await adoptLists(target, donor, xml, () => {
    addRel((id) => `<Relationship Id="${id}" Type="${REL_NS}/numbering" Target="numbering.xml"/>`);
    addType('PartName="/word/numbering.xml"', `<Override PartName="/word/numbering.xml" ContentType="${XML_PART}.numbering+xml"/>`);
  });

  const taken = (await partText(target, 'word/document.xml'))!;
  let drawing = Math.max(0, ...[...taken.matchAll(/<wp:docPr [^>]*?\bid="(\d+)"/g)].map((m) => Number(m[1])));
  xml = xml.replace(/(<wp:docPr id=")\d+/g, (_m, open) => `${open}${++drawing}`);
  const marked = Math.max(0, ...[...taken.matchAll(/ w:id="(\d+)"/g)].map((m) => Number(m[1])));
  xml = xml.replace(/( w:id=")(\d+)/g, (_m, open, id) => `${open}${marked + Number(id)}`);

  target.file(relsName, rels);
  target.file('[Content_Types].xml', types);
  return xml;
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

/** A part name in the one form relationship targets, zip names and slide files are compared in: percent
 *  escapes decoded (one that cannot be is left as written), and case ignored. */
const partKey = (name: string): string => name.replace(/(%[0-9a-f]{2})+/gi, (escaped) => {
  try { return decodeURIComponent(escaped); } catch { return escaped; }
}).toLowerCase();

/**
 * Takes a slide out of the deck with everything only it reached (its notes, its pictures): parts are kept only when
 * a chain of relationships from the package root still leads to them, and links to the slide are removed. The
 * thumbnail and the slide titles in the document properties could still show it, so they go too.
 */
export async function removeSlide(zip: JSZip, slide: { rId: string; file: string }): Promise<void> {
  const names = new Map(Object.values(zip.files).filter((f) => !f.dir).map((f) => [partKey(f.name), f.name]));
  const gone = partKey(slide.file);
  const kept = new Set([partKey('[Content_Types].xml')]);
  const queue = [''];   // the package root
  for (let part = queue.pop(); part !== undefined; part = queue.pop()) {
    const relsName = names.get(partKey(part.replace(/([^/]*)$/, '_rels/$1.rels')));
    if (relsName === undefined) continue;
    let rels = await zip.file(relsName)!.async('string');
    kept.add(partKey(relsName));
    for (const relationship of rels.match(/<(?:\w+:)?Relationship\s[^>]*>/g) ?? []) {
      const attr = (name: string): string | undefined => new RegExp(`\\s${name}=(["'])(.*?)\\1`).exec(relationship)?.[2];
      const target = attr('Target');
      if (!target || attr('TargetMode') === 'External') continue;
      const to = partKey(new URL(target.replace(/&amp;/g, '&'), `http://deck/${part}`).pathname.slice(1));
      if (to === gone || attr('Type')?.endsWith('/thumbnail')) {
        rels = rels.replace(relationship, '');
        zip.file(relsName, rels);
        const xml = await zip.file(part)?.async('string');
        // The slide list entry, a custom show's entry or a hyperlink that pointed at the slide.
        const link = new RegExp(`<(p:sldId|p:sld|a:hlinkClick|a:hlinkHover|a:hlinkMouseOver)\\b[^>]*\\sr:id="${attr('Id')}"[^>]*?(/>|>[\\s\\S]*?</\\1>)`, 'g');
        if (xml !== undefined) {
          // A section names the slide by its number in the slide list.
          const number = new RegExp(`<p:sldId\\b[^>]*\\sid="(\\d+)"[^>]*\\sr:id="${attr('Id')}"`).exec(xml)?.[1];
          zip.file(part, xml.replace(link, '').replace(new RegExp(`<p14:sldId id="${number}"\\s*/>`, 'g'), ''));
        }
      } else if (!kept.has(to)) {
        const name = names.get(to);
        kept.add(to);
        if (name !== undefined) queue.push(name);
      }
    }
  }
  if (!kept.has('ppt/presentation.xml')) throw new Error('Malformed pptx: the package does not lead to its presentation');
  const dropped = [...names].filter(([key]) => !kept.has(key)).map(([, name]) => name);
  let types = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
  for (const name of dropped) {
    zip.remove(name);
    types = types.replace(/<Override\b[^>]*>/g, (o) => (o.includes(`PartName="/${name}"`) ? '' : o));
  }
  if (types) zip.file('[Content_Types].xml', types);
  const app = await zip.file('docProps/app.xml')?.async('string');
  if (app) zip.file('docProps/app.xml', app.replace(/<(HeadingPairs|TitlesOfParts)>[\s\S]*?<\/\1>/g, ''));
}

export function slideTitleFromXml(slideXml: string): string {
  return slideShapes(slideXml).title;
}
