import type { Career } from "./career";
import { hourAt } from "./day";
import type { Palette } from "./palette";
import { still } from "./scene";

/** The end of a run as a picture to keep: the year, the résumé in its gap, and the sky at that hour.
    It is made on this device, like everything else here. */
export async function poster(career: Career, font: string, mono: string, palette: Palette): Promise<Blob> {
  const width = 1600, height = 1000, paper = 500, left = (width - paper) / 2, foot = 706, inset = 40;
  const sky = document.createElement("canvas");
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const c = canvas.getContext("2d")!;
  const text = (value: string, x: number, y: number, style: string, fill: string, align: CanvasTextAlign = "left") => {
    c.font = style; c.fillStyle = fill; c.textAlign = align; c.fillText(value, x, y);
  };
  const { ink, muted: soft, sheet, ground } = palette.css;
  const small = `500 13px ${mono}`, body = `500 20px ${font}`;

  const lines = career.lines.length ? career.lines : ["Looked for a page that had moved on"];
  const rows: string[] = [];
  c.font = body;
  for (const skill of career.skills.length ? career.skills : ["Falling, mostly"]) {
    const wider = rows.length ? `${rows.at(-1)}, ${skill}` : skill;
    if (rows.length && c.measureText(wider).width <= paper - inset * 2) rows[rows.length - 1] = wider;
    else rows.push(skill);
  }
  /* The paper is as long as the career on it, and stands on the ground. */
  const tall = 322 + (lines.length + rows.length) * 31;
  still(sky, font, { width, height, horizon: 620, top: 84, gap: paper + 90, sun: foot - tall + 60 }, career.years, String(career.lastYear), palette);
  c.fillStyle = ground;
  c.fillRect(0, 0, width, height);
  c.drawImage(sky, 0, 0);
  let y = foot - tall;
  c.save();
  c.shadowColor = "#0003"; c.shadowBlur = 70; c.shadowOffsetY = 20;
  c.fillStyle = sheet;
  c.beginPath(); c.roundRect(left, y, paper, tall, 6); c.fill();
  c.restore();
  const x = left + inset;
  text(career.title, x, y += 80, `680 44px ${font}`, ink);
  text(`${career.length}, ${career.dates}`, x, y += 32, `400 19px ${font}`, soft);
  text("EXPERIENCE", x, y += 52, small, soft);
  for (const line of lines) text(line, x, y += 31, body, ink);
  text("SKILLS PICKED UP", x, y += 46, small, soft);
  for (const [index, row] of rows.entries()) text(index < rows.length - 1 ? `${row},` : row, x, y += 31, body, ink);
  y += 48;
  c.fillStyle = `rgb(${hourAt(career.years, palette).floor.map((value) => value * 255).join(" ")} / .5)`;
  c.beginPath(); c.roundRect(x - 16, y - 25, paper - inset * 2 + 32, 76, 8); c.fill();
  text("GAPS CLEARED", x, y, small, soft);
  text("REASON FOR LEAVING", x + 150, y, small, soft);
  text(String(career.gaps), x, y + 34, `680 26px ${font}`, ink);
  text(career.leaving, x + 150, y + 33, `600 20px ${font}`, ink);

  /* The headline in the site's two tones */
  const style = `600 56px ${font}`;
  c.font = style;
  const first = c.measureText(`${career.heading} `).width, whole = first + c.measureText(career.soft).width;
  text(career.heading, (width - whole) / 2, 812, style, ink);
  text(career.soft, (width - whole) / 2 + first, 812, style, soft);
  text(career.advice, width / 2, 858, `400 24px ${font}`, soft, "center");
  text("Mind the Gap", 64, height - 52, `600 26px ${font}`, ink);
  text("app.localats.com/play/", width - 64, height - 52, `500 20px ${mono}`, soft, "right");
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("The résumé could not be drawn.")), "image/png"));
}
