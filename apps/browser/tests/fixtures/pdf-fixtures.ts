type Draw = [x: number, y: number, text: string];
const stream = (content: string) => `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;

// Actual PDF streams with deterministic coordinates and a portable ToUnicode mapping.
export function makePdf(pages: Draw[][], imageOnly = false): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 4 0 R >>",
    stream(`/CIDInit /ProcSet findresource begin
12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /LocalATSFixture def
/CMapType 2 def
1 begincodespacerange <00> <FF> endcodespacerange
2 beginbfchar <80> <FB01> <81> <FB02> endbfchar
endcmap CMapName currentdict /CMap defineresource pop end end`),
    "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /ASCIIHexDecode /Length 3 >>\nstream\n00>\nendstream",
  ];
  for (const [index, page] of pages.entries()) {
    const contents = page.map(([x, y, text]) => {
      const encoded = text.replace(/ﬁ/g, "\x80").replace(/ﬂ/g, "\x81");
      const code = Array.from(encoded, (char) => char.charCodeAt(0).toString(16).padStart(2, "0")).join("");
      return `BT /F1 11 Tf ${x} ${y} Td <${code}> Tj ET`;
    });
    if (imageOnly) contents.push("q 160 0 0 160 40 40 cm /Im1 Do Q");
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 5 0 R >> >> /Contents ${7 + index * 2} 0 R >>`,
      stream(contents.join("\n")),
    );
  }
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f "];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n${offsets.join("\n")}\ntrailer << /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

export const fixtures = {
  single: makePdf([[[45, 750, "Alex Rivera"], [45, 725, "Backend engineering, January 2018 to December 2024."], [45, 709, "Operated Kubernetes for production services."]]]),
  sidebar: makePdf([[
    [45, 750, "Experience"], [45, 730, "Operated Kubernetes for production."], [45, 710, "Built and shipped payments services."],
    [380, 742, "Education"], [380, 721, "Degree in computer science."], [380, 701, "Web programming coursework."],
  ]]),
  earliestRole: makePdf([[
    [30, 750, "Professional Experience"],
    [30, 710, "Senior Engineer | Signal Technologies"], [30, 690, "Jan 2019 - Jan 2024"],
    [30, 670, "Led deployment and supported production systems."],
    [30, 630, "Graduate Engineer Trainee | Acme"], [30, 610, "June, 2015 - Dec 2018"],
    [30, 590, "Built and tested backend services."],
    [410, 745, "Skills"], [421, 714, "Python, PostgreSQL, Docker"], [410, 682, "Education"],
    [421, 655, "B.Tech Computer Science"], [410, 622, "MIT | 2011 - 2015"], [410, 568, "Certifications"],
  ]]),
  table: makePdf([[
    [45, 740, "Experience"], [250, 740, "Dates"],
    [45, 721, "Backend engineer"], [250, 721, "January 2018 to December 2024"],
    [45, 702, "Platform engineer"], [250, 702, "June 2020 to December 2021"],
  ]]),
  ligatures: makePdf([[[45, 710, "Optimized the ﬁle upload and conﬁgured automated checks for the workﬂow."]]]),
  repeated: makePdf([
    [[45, 770, "Alex Rivera | resume"], [45, 740, "Backend Engineering at Bellwether Systems."], [45, 30, "Page 1 of 2"]],
    [[45, 770, "Alex Rivera | resume"], [45, 740, "Production Kubernetes rollouts and reporting."], [45, 30, "Page 2 of 2"]],
  ]),
  scanned: makePdf([[]], true),
  corrupt: new TextEncoder().encode("%PDF-1.4\nnot a valid document"),
};
