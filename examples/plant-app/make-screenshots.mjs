// Draws the screenshots of the example: a made-up plant app, no real product.
// Run it from the package folder: node examples/plant-app/make-screenshots.mjs
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const color = { page: "#f6f4ee", card: "#ffffff", ink: "#1f2a22", soft: "#6b766d", line: "#e6e3d8", green: "#2e7d4f", pale: "#dcebdd", sun: "#f0b03f", sunPale: "#faecc9", water: "#3f86ba", empty: "#efece3" };

const icon = (paths, size, stroke, width = 1.8) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" style="display:block">${paths}</svg>`;
const drop = '<path d="M12 3.200s6.500 6.900 6.500 11.300a6.500 6.500 0 0 1-13 0C5.500 10.100 12 3.200 12 3.200z"/>';
const sprout = '<path d="M12 21v-9M12 14c-5 0-7.500-3-7.500-8C9.500 6 12 9 12 14zM12 11c0-4.500 2.500-7 7.500-7 0 4.700-2.500 7-7.500 7z"/>';
const sun = '<circle cx="12" cy="12" r="4"/><path d="M12 2.800v2M12 19.200v2M2.800 12h2M19.200 12h2M5.500 5.500l1.400 1.400M17.100 17.100l1.400 1.400M18.500 5.500l-1.400 1.400M6.900 17.100l-1.400 1.400"/>';
const book = '<path d="M6.500 3.500h11a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-11a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zM8.500 3.500v17M12 8.500h3.500M12 12h3.500"/>';
const monstera = '<path d="M12 21.500V9M12 17c-6.500 0-9-4.500-8-9.500C6 4 9.500 2.800 12 2.800S18 4 20 7.500c1 5-1.500 9.500-8 9.500zM4 11.500l4.500-.8M20 11.500l-4.500-.8M6 6.500l3.500 1.200M18 6.500l-3.500 1.200"/>';
const calathea = '<path d="M12 21.500V6M12 18.500c-4-1.500-5.500-5-5.500-8.500S9 4 12 2.500c3 1.500 5.500 4 5.500 7.500s-1.500 7-5.500 8.500zM12 15l-3-2.500M12 15l3-2.500M12 11 9.300 8.700M12 11l2.700-2.300"/>';
const fern = '<path d="M12 21.500V3M12 8 8 5.500M12 8l4-2.500M12 12 6.500 9M12 12l5.500-3M12 16l-6.500-3.500M12 16l6.500-3.500"/>';
const calendar = '<path d="M5 5.500h14a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6.500a1 1 0 0 1 1-1zM4 10h16M8.500 3.500v4M15.500 3.500v4"/>';

const statusBar = `<div style="position:absolute;z-index:3;left:0;right:0;top:0;height:59px;box-sizing:border-box;padding:21px 32px 0 52px;display:flex;justify-content:space-between;font-size:17px;font-weight:600;letter-spacing:-.2px">
  <span>9:41</span>
  <span style="display:flex;align-items:center;gap:6px;height:20px">
    <svg width="18" height="12" viewBox="0 0 18 12" fill="${color.ink}"><rect y="8" width="3" height="4" rx=".9"/><rect x="5" y="5.500" width="3" height="6.500" rx=".9"/><rect x="10" y="3" width="3" height="9" rx=".9"/><rect x="15" width="3" height="12" rx=".9"/></svg>
    <svg width="17" height="12" viewBox="0 0 17 12" fill="none" stroke="${color.ink}" stroke-width="2" stroke-linecap="round"><path d="M1.500 4.300a10 10 0 0 1 14 0M4.100 7a6.200 6.200 0 0 1 8.800 0"/><circle cx="8.500" cy="10" r="1.100" fill="${color.ink}" stroke="none"/></svg>
    <svg width="27" height="13" viewBox="0 0 27 13" fill="none"><rect x=".5" y=".5" width="23" height="12" rx="3.800" stroke="${color.ink}" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2.500" fill="${color.ink}"/><path d="M25 4.500v4c.8-.3 1.300-1.100 1.300-2s-.5-1.700-1.300-2z" fill="${color.ink}" opacity=".45"/></svg>
  </span>
</div>`;

const tabBar = (active) => `<div style="position:absolute;left:0;right:0;bottom:0;height:86px;background:#fff;border-top:1px solid ${color.line};display:flex;justify-content:space-around;padding:10px 10px 0;box-sizing:border-box;font-size:11px;font-weight:500">
  ${[["Today", drop], ["Plants", sprout], ["Light", sun], ["Journal", book]]
    .map(([name, paths], index) => `<div style="width:70px;display:grid;justify-items:center;gap:4px;align-content:start;color:${index === active ? color.green : color.soft}">${icon(paths, 26, index === active ? color.green : color.soft)}${name}</div>`)
    .join("")}
  <div style="position:absolute;left:50%;bottom:8px;width:139px;height:5px;margin-left:-69px;border-radius:3px;background:${color.ink}"></div>
</div>`;

const card = (content, style = "") => `<div style="background:${color.card};border:1px solid ${color.line};border-radius:22px;padding:20px;${style}">${content}</div>`;
const badge = (paths, background = color.pale, stroke = color.green) => `<div style="flex:none;width:48px;height:48px;border-radius:14px;background:${background};display:grid;place-items:center">${icon(paths, 28, stroke)}</div>`;
const row = (paths, title, note, right = "", first = false) =>
  `<div style="display:flex;align-items:center;gap:14px;padding:${first ? "0 0 14px" : "14px 0"};${first ? "" : `border-top:1px solid ${color.line}`}">${paths}<div style="flex:1"><div style="font-size:17px;font-weight:600">${title}</div><div style="font-size:14px;color:${color.soft};margin-top:2px">${note}</div></div>${right}</div>`;
const tick = (done) => `<div style="width:28px;height:28px;box-sizing:border-box;border-radius:50%;display:grid;place-items:center;${done ? `background:${color.green}` : `border:2px solid ${color.line}`}">${done ? icon('<path d="m6.500 12.500 3.700 3.700 7.300-8"/>', 20, "#fff", 2.600) : ""}</div>`;
const title = (text) => `<div style="font-size:32px;font-weight:700;letter-spacing:-.6px">${text}</div>`;
const label = (text) => `<div style="font-size:18px;font-weight:600">${text}</div>`;

const today = `<div style="padding:76px 20px 0">
  <div style="font-size:15px;color:${color.soft};margin-bottom:4px">Tuesday, 12 May</div>${title("3 plants need water")}
  ${card(
    `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">${label("Water today")}${icon(drop, 24, color.water, 2)}</div>
    ${row(badge(monstera), "Monstera", "300 ml, top soil is dry", tick(true))}${row(badge(calathea), "Calathea", "150 ml, use soft water", tick(false))}${row(badge(fern), "Boston fern", "200 ml, mist the leaves", tick(false)).replace("padding:14px 0", "padding:14px 0 0")}`,
    "margin-top:44px"
  )}
  ${card(row(badge(sun, color.sunPale, "#b87a12"), "Good light until 16:40", "Turn the fiddle leaf fig a quarter", "", true).replace("0 0 14px", "0"), "margin-top:16px")}
  ${card(
    `${label("This week")}<div style="display:flex;justify-content:space-between;margin-top:14px">${["M", "T", "W", "T", "F", "S", "S"]
      .map((day, index) => `<div style="display:grid;justify-items:center;gap:7px;font-size:13px;color:${index === 1 ? color.ink : color.soft};font-weight:${index === 1 ? 600 : 400}">${day}<div style="width:34px;height:34px;box-sizing:border-box;border-radius:50%;background:${index === 0 ? color.green : index === 1 ? color.pale : color.empty};display:grid;place-items:center">${index === 0 ? icon('<path d="m6.500 12.500 3.700 3.700 7.300-8"/>', 20, "#fff", 2.600) : index === 1 ? `<b style="font-size:14px;color:${color.green}">3</b>` : index === 4 ? `<span style="font-size:14px">1</span>` : ""}</div></div>`)
      .join("")}</div>`,
    "margin-top:16px"
  )}
</div>${tabBar(0)}`;

const leaf = (x, y, turn, size, fill) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${size})"><path d="M0 0C-34-8-46-44-34-78-20-104-6-112 0-116 6-112 20-104 34-78 46-44 34-8 0 0z" fill="${fill}"/><path d="M0-4V-100M-37-52l22 9M37-52l-22 9M-37-76l22 9M37-76l-22 9M-32-28l17 7M32-28l-17 7" stroke="${color.pale}" stroke-width="5" stroke-linecap="round" fill="none"/></g>`;
const plant = `<div style="height:330px;background:${color.pale};display:grid;place-items:end center"><svg width="330" height="276" viewBox="0 0 330 276">
  <path d="M165 214C160 170 128 150 104 126M165 214c4-46 34-70 62-92M165 214c-3-52-2-84 2-118M165 214c-16-26-44-34-66-36M165 214c16-28 46-36 70-34" fill="none" stroke="#256943" stroke-width="5" stroke-linecap="round"/>
  ${leaf(104, 130, -38, 0.8, "#37905c")}${leaf(228, 126, 40, 0.82, "#2e7d4f")}${leaf(167, 104, 3, 0.86, "#256943")}${leaf(98, 180, -72, 0.6, "#2e7d4f")}${leaf(236, 182, 74, 0.6, "#37905c")}
  <path d="M112 206h106l-11 62a10 10 0 0 1-10 8h-64a10 10 0 0 1-10-8z" fill="#d98b5f"/><rect x="104" y="196" width="122" height="24" rx="7" fill="#e79c70"/></svg></div>
<div style="padding:22px 20px 0">
  <div style="display:flex;justify-content:space-between;align-items:center"><div>${title("Monstera")}<div style="font-size:16px;color:${color.soft};margin-top:3px">Living room, east window</div></div><div style="background:${color.pale};color:${color.green};font-size:14px;font-weight:600;border-radius:99px;padding:8px 14px">Doing well</div></div>
  ${card(
    `<div style="display:flex;justify-content:space-between;align-items:baseline">${label("Soil moisture")}<div style="font-size:15px;color:${color.water};font-weight:600">41%</div></div>
    <svg width="320" height="112" viewBox="0 0 320 112" style="display:block;margin-top:14px"><path d="M0 14C34 34 54 78 88 90 98 93 100 12 112 12c40 6 60 66 100 78 10 3 12-76 24-76 32 6 54 32 84 48V112H0z" fill="${color.water}" opacity=".12"/><path d="M0 94H320" stroke="${color.sun}" stroke-width="2" stroke-dasharray="6 6"/><path d="M0 14C34 34 54 78 88 90 98 93 100 12 112 12c40 6 60 66 100 78 10 3 12-76 24-76 32 6 54 32 82 47" fill="none" stroke="${color.water}" stroke-width="4" stroke-linecap="round"/></svg>
    <div style="display:flex;justify-content:space-between;font-size:13px;color:${color.soft};margin-top:10px"><span>28 Apr</span><span>5 May</span><span>12 May</span></div>`,
    "margin-top:20px"
  )}
  ${card(row(badge(calendar), "Next watering", "Friday, 300 ml", "", true).replace("0 0 14px", "0"), "margin-top:16px;padding:16px 20px")}
</div>${tabBar(1)}`;

const light = `<div style="padding:76px 20px 0">
  <div style="font-size:15px;color:${color.soft};margin-bottom:4px">Hallway, by the door</div>${title("Light at home")}
  ${card(
    `<div style="display:grid;justify-items:center"><svg width="240" height="136" viewBox="0 0 240 136"><path d="M20 122a100 100 0 0 1 200 0" fill="none" stroke="${color.empty}" stroke-width="22" stroke-linecap="round"/><path d="M20 122a100 100 0 0 1 158-81.500" fill="none" stroke="${color.sun}" stroke-width="22" stroke-linecap="round"/></svg>
    <div style="font-size:44px;font-weight:700;letter-spacing:-1px;margin-top:-52px">820 lux</div><div style="font-size:15px;color:${color.soft};margin-top:8px">Bright, no direct sun</div></div>`,
    "margin-top:44px;padding:28px 20px 24px"
  )}
  <div style="margin:26px 0 12px">${label("Fits well here")}</div>
  ${card(`${row(badge(sprout), "Rubber plant", "Likes 600 to 1000 lux", "", true)}${row(badge(calathea), "Snake plant", "Copes with less")}${row(badge(monstera), "Pothos", "Grows faster with more").replace("padding:14px 0", "padding:14px 0 0")}`)}
</div>${tabBar(2)}`;

const folder = fileURLToPath(new URL("screenshots/", import.meta.url));
await mkdir(folder, { recursive: true });
const browser = await chromium.launch(process.env.FRONDFRAME_BROWSER ? { executablePath: process.env.FRONDFRAME_BROWSER } : { channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3 });
for (const [index, [name, html]] of Object.entries({ today, plant, light }).entries()) {
  await page.setContent(`<body style="margin:0;height:874px;position:relative;overflow:hidden;background:${color.page};color:${color.ink};font-family:Inter,system-ui,sans-serif">${statusBar}${html}</body>`);
  await writeFile(`${folder}/0${index + 1}-${name}.png`, await page.screenshot());
}
await browser.close();
