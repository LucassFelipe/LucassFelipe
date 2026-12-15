#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const LOGIN = process.env.GITHUB_LOGIN;
const TOKEN = process.env.GITHUB_TOKEN;
const OUT_DIR = process.env.OUT_DIR || "activity-dist";

if (!LOGIN || !TOKEN) {
  console.error("GITHUB_LOGIN e GITHUB_TOKEN são obrigatórios.");
  process.exit(1);
}

const TZ = "America/Sao_Paulo";
const currentDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());

const shift = (iso, days) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

// O calendário vai até o dia corrente, como no perfil do GitHub. O dia atual entra
// como está (pode estar incompleto); o run agendado do Actions costuma atrasar horas,
// então encerrar em "ontem" deixaria o gráfico com dois dias de atraso.
const from = shift(currentDay, -364);
const queryTo = currentDay;

const query = `query($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    contributionsCollection(from: $from, to: $to) {
      contributionCalendar {
        weeks { contributionDays { date contributionCount } }
      }
    }
  }
}`;

const response = await fetch("https://api.github.com/graphql", {
  method: "POST",
  headers: {
    Authorization: `bearer ${TOKEN}`,
    "Content-Type": "application/json",
    "User-Agent": "profile-activity-chart",
  },
  body: JSON.stringify({
    query,
    variables: { login: LOGIN, from: `${from}T00:00:00-03:00`, to: `${queryTo}T23:59:59-03:00` },
  }),
});

const payload = await response.json();
if (!response.ok || payload.errors) {
  console.error(JSON.stringify(payload.errors ?? payload, null, 2));
  process.exit(1);
}

const weeks = payload.data?.user?.contributionsCollection?.contributionCalendar?.weeks;
if (!weeks) {
  console.error("Resposta inesperada da API.");
  process.exit(1);
}

const days = weeks
  .flatMap((week) => week.contributionDays)
  .filter((day) => day.date >= from && day.date <= queryTo)
  .sort((a, b) => a.date.localeCompare(b.date));

if (days.length < 360) {
  console.error(`Esperava ~365 dias, recebi ${days.length}.`);
  process.exit(1);
}

const values = days.map((day) => day.contributionCount);
const ma = values.map((_, i) => {
  const window = values.slice(Math.max(0, i - 6), i + 1);
  return window.reduce((sum, v) => sum + v, 0) / window.length;
});

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const label = (iso, withYear = false) => {
  const [year, month, day] = iso.split("-");
  return `${MONTHS[Number(month) - 1]} ${day}${withYear ? `, ${year}` : ""}`;
};
const esc = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const num = (value) => {
  if (!Number.isFinite(value)) throw new Error("coordenada inválida");
  return value.toFixed(2);
};

const W = 1120;
const H = 410;
const X0 = 70;
const X1 = 1078;
const Y0 = 116;
const Y1 = 348;
const BLUE = "#58a6ff";
const MUTED = "#8b949e";
const TEXT = "#f0f6fc";

const n = days.length;
const xAt = (i) => X0 + (i / (n - 1)) * (X1 - X0);
const peak = Math.max(...ma);
const yMax = Math.max(1, Math.ceil(peak / 10) * 10);
const yAt = (v) => Y1 - (v / yMax) * (Y1 - Y0);

const points = ma.map((v, i) => [xAt(i), yAt(v)]);
const line = points.map(([x, y], i) => `${i === 0 ? "M" : "L"} ${num(x)} ${num(y)}`).join(" ");
const area = `M ${num(points[0][0])} ${num(Y1)} ${points
  .map(([x, y]) => `L ${num(x)} ${num(y)}`)
  .join(" ")} L ${num(points.at(-1)[0])} ${num(Y1)} Z`;

const grid = [0, 1, 2, 3]
  .map((k) => {
    const y = Y0 + ((Y1 - Y0) * k) / 3;
    const value = Math.round((yMax * (3 - k)) / 3);
    const opacity = k === 3 ? "0.9" : "0.52";
    return `    <line x1="${X0}" y1="${num(y)}" x2="${X1}" y2="${num(y)}" stroke="#21262d" stroke-width="1" opacity="${opacity}"/>
    <text x="56" y="${num(y + 4)}" fill="${MUTED}" font-size="12" text-anchor="end" opacity="0.82">${value}</text>`;
  })
  .join("\n");

const step = Math.max(1, Math.ceil(n / 6));
const xIndexes = [];
for (let i = 0; i < n - 1; i += step) xIndexes.push(i);
if (xAt(n - 1) - xAt(xIndexes.at(-1)) > 90) xIndexes.push(n - 1);

const xLabels = xIndexes
  .map((i) => {
    const anchor = i === 0 ? "start" : i === n - 1 ? "end" : "middle";
    return `    <text x="${num(xAt(i))}" y="389" fill="${MUTED}" font-size="12" text-anchor="${anchor}" opacity="0.86">${label(days[i].date)}</text>`;
  })
  .join("\n");

const total = values.reduce((sum, v) => sum + v, 0);
const activeDays = values.filter((v) => v > 0).length;
const recent = ma.at(-1);

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">
  <title>GitHub contribution activity</title>
  <desc>${esc(`${activeDays} active days, 7-day moving average, recent average ${recent.toFixed(1)} contributions per day.`)}</desc>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#111821"/><stop offset="1" stop-color="#0d1117"/>
    </linearGradient>
    <linearGradient id="area" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${BLUE}" stop-opacity="0.26"/>
      <stop offset="1" stop-color="${BLUE}" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="18" fill="url(#bg)"/>
  <g font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
    <text x="70" y="34" fill="${TEXT}" font-size="20" font-weight="700" letter-spacing="-0.25">GitHub contribution activity</text>
    <text x="70" y="58" fill="${MUTED}" font-size="12">@${esc(LOGIN)} · ${label(days[0].date, true)} → ${label(days.at(-1).date, true)}</text>
    <text x="70" y="78" fill="${MUTED}" font-size="12" opacity="0.94">${n} days · 7-day moving average · ${total} contributions · ${activeDays} active days · recent ${recent.toFixed(1)}/day</text>
    <g transform="translate(896,30)" font-size="12" fill="${MUTED}">
      <line x1="0" y1="0" x2="25" y2="0" stroke="${BLUE}" stroke-width="2.6" stroke-linecap="round"/>
      <text x="33" y="4">7d average</text>
    </g>
${grid}
    <path d="${area}" fill="url(#area)" stroke="none"/>
    <path d="${line}" fill="none" stroke="${BLUE}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
${xLabels}
  </g>
</svg>
`;

mkdirSync(OUT_DIR, { recursive: true });
const outFile = join(OUT_DIR, "activity-365d.svg");
writeFileSync(outFile, svg);
console.log(`${outFile}: ${n} dias, pico da média ${peak.toFixed(1)}/dia, recente ${recent.toFixed(1)}/dia`);
