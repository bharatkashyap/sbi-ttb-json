import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const SBI_URL = "https://sbi.bank.in/documents/16012/1400784/FOREX_CARD_RATES.pdf";
const HUNDRED_UNITS = new Set(["JPY", "IDR", "THB", "KRW"]);
const CURRENCIES = new Set("USD AED AUD BDT BHD CAD CHF CNY DKK EUR GBP HKD IDR JPY KES KRW KWD LKR MYR NOK NZD OMR PKR QAR RUB SAR SEK SGD THB TRY ZAR".split(" "));

export function validatePdf(bytes) {
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    throw new Error("SBI returned a non-PDF response; existing data was not changed");
  }
}

export function parseSbiText(text, now = new Date(), { historical = false } = {}) {
  if (!/STATE BANK OF INDIA\s*-\s*FOREX CARD RATES/i.test(text) || !/TT\s+BUY/i.test(text)) {
    throw new Error("Unrecognized SBI rate table");
  }
  const match = text.match(/\bDate\s*:?\s*(\d{2})-(\d{2})-(\d{4})\b/i);
  if (!match) throw new Error("SBI PDF has no publication date");
  const date = `${match[3]}-${match[2]}-${match[1]}`;
  const published = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(published) || new Date(published).toISOString().slice(0, 10) !== date) {
    throw new Error("Invalid SBI publication date");
  }
  // Use the publication date, never the scrape date, including weekends/holidays.
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
  const ageDays = (Date.parse(`${today}T00:00:00Z`) - published) / 86400000;
  if (ageDays < 0 || (!historical && ageDays > 7)) throw new Error(`SBI publication date is outside the last seven days: ${date}`);
  const clock = text.match(/\bTime\s*:?\s*(\d{1,2}):(\d{2})\s*(AM|PM)\b/i);
  if (!clock || Number(clock[1]) < 1 || Number(clock[1]) > 12 || Number(clock[2]) > 59) {
    throw new Error("SBI PDF has no valid publication time");
  }
  const publicationMinute = (Number(clock[1]) % 12 + (clock[3].toUpperCase() === "PM" ? 12 : 0)) * 60 + Number(clock[2]);
  const rates = {};
  // pdftotext -layout keeps the TT BUY column immediately after CODE/INR.
  for (const line of text.split(/\r?\n/)) {
    const row = line.match(/\b([A-Z]{3})\/INR\s+(.+)$/);
    if (!row || !CURRENCIES.has(row[1])) continue;
    const columns = row[2].trim().split(/\s+/);
    if (columns.length !== 8 || columns.some(value => !/^\d[\d,]*(?:\.\d+)?$/.test(value))) {
      throw new Error(`Invalid SBI table row: ${row[1]}`);
    }
    if (row[1] in rates) throw new Error(`Duplicate SBI currency: ${row[1]}`);
    const value = Number(columns[0].replaceAll(",", ""));
    rates[row[1]] = HUNDRED_UNITS.has(row[1]) ? Number((value / 100).toFixed(6)) : value;
  }
  if (Object.keys(rates).length < 20 || !(rates.USD > 0) || !(rates.THB > 0)) {
    throw new Error("Incomplete SBI rates: expected at least 20 currencies and positive USD/THB TT BUY rates");
  }
  return { date, publicationMinute, sourceUrl: SBI_URL, rates };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

export function updateDataset(root, entry, pdf, { historical = false } = {}) {
  const dataDir = path.join(root, "data");
  const byDateDir = path.join(dataDir, "by-date");
  const documents = new Map();
  for (const name of fs.existsSync(byDateDir) ? fs.readdirSync(byDateDir) : []) {
    if (!name.endsWith(".json")) continue;
    const document = JSON.parse(fs.readFileSync(path.join(byDateDir, name), "utf8"));
    documents.set(document.date, document);
  }
  const latestDate = [...documents.keys()].sort().at(-1);
  const previous = documents.get(entry.date);
  if ((!historical && latestDate && entry.date < latestDate) || (previous?.publicationMinute > entry.publicationMinute)) {
    throw new Error("SBI returned an older publication; existing data was not changed");
  }
  documents.set(entry.date, entry);
  const byCurrency = new Map();
  for (const date of [...documents.keys()].sort()) {
    for (const [currency, rate] of Object.entries(documents.get(date).rates)) {
      if (!byCurrency.has(currency)) byCurrency.set(currency, []);
      byCurrency.get(currency).push({ date, rate });
    }
  }
  // Validation and index construction complete before any dataset writes.
  writeJson(path.join(byDateDir, `${entry.date}.json`), entry);
  const latest = {};
  for (const [currency, rows] of byCurrency) {
    writeJson(path.join(dataDir, "currency", `${currency}.json`), rows);
    latest[currency] = rows.at(-1);
  }
  writeJson(path.join(dataDir, "latest.json"), latest);
  const archive = path.join(dataDir, "pdf", `${entry.date}.pdf`);
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.writeFileSync(archive, pdf);
}

export function scrapeSbi(root = process.cwd()) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "sbi-direct-"));
  try {
    const pdfPath = path.join(temp, "rates.pdf");
    execFileSync("curl", [
      "--fail", "--silent", "--show-error", "--location", "--retry", "2",
      "--connect-timeout", "10", "--max-time", "30", "--proto", "=https",
      "--proto-redir", "=https", "--user-agent", "Mozilla/5.0",
      "--output", pdfPath, SBI_URL,
    ], { stdio: "inherit" });
    const pdf = fs.readFileSync(pdfPath);
    validatePdf(pdf);
    const text = execFileSync("pdftotext", ["-layout", pdfPath, "-"], {
      encoding: "utf8", maxBuffer: 10 * 1024 * 1024,
    });
    const entry = parseSbiText(text);
    updateDataset(root, entry, pdf);
    console.log(JSON.stringify({ source: "sbi-direct", date: entry.date, currencies: Object.keys(entry.rates).length }));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) scrapeSbi();
