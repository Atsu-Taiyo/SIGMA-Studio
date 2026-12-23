import JSZip from "jszip";

const NAMES = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const PACKAGE = "http://schemas.openxmlformats.org/package/2006", OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PART = "application/vnd.openxmlformats-officedocument.presentationml";
const emu = (px: number) => px * 9525;
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** Where each slide has its box and its picture, in the pixels of a slide of 960 × 540. */
export const DECK = { width: 960, height: 540, box: { x: 96, y: 72, w: 480, h: 120 }, picture: { x: 624, y: 336, w: 240, h: 132 } };

const place = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) =>
  `<a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;

/** A PowerPoint file with a slide for each of `texts`: a yellow box which holds the text, and a picture. */
export async function deck(texts: string[]): Promise<Uint8Array> {
  const zip = new JSZip();
  const put = (path: string, body: string) => zip.file(path, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`);
  const relations = (all: [id: string, type: string, target: string][]) =>
    `<Relationships xmlns="${PACKAGE}/relationships">${all.map(([id, type, target]) => `<Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${target}"/>`).join("")}</Relationships>`;
  put("[Content_Types].xml", `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="${PART}.presentation.main+xml"/>
    ${texts.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${PART}.slide+xml"/>`).join("")}</Types>`);
  put("_rels/.rels", relations([["rId1", "officeDocument", "ppt/presentation.xml"]]));
  put("ppt/presentation.xml", `<p:presentation ${NAMES}><p:sldSz cx="${emu(DECK.width)}" cy="${emu(DECK.height)}"/>
    <p:sldIdLst>${texts.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join("")}</p:sldIdLst></p:presentation>`);
  put("ppt/_rels/presentation.xml.rels", relations(texts.map((_, i) => [`rId${i + 1}`, "slide", `slides/slide${i + 1}.xml`])));
  texts.forEach((text, i) => {
    put(`ppt/slides/slide${i + 1}.xml`, `<p:sld ${NAMES}><p:cSld><p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>${place(DECK.box)}<a:solidFill><a:srgbClr val="FFE599"/></a:solidFill><a:ln w="19050"><a:solidFill><a:srgbClr val="BF9000"/></a:solidFill></a:ln></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="ja-JP" sz="2400"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>
      <p:pic><p:nvPicPr><p:cNvPr id="3" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${place(DECK.picture)}</p:spPr></p:pic>
    </p:spTree></p:cSld></p:sld>`);
    put(`ppt/slides/_rels/slide${i + 1}.xml.rels`, relations([["rId1", "image", "../media/image1.png"]]));
  });
  zip.file("ppt/media/image1.png", PIXEL, { base64: true });
  return zip.generateAsync({ type: "uint8array" });
}
