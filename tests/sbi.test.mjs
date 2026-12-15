import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseSbiText, validatePdf, updateDataset, SBI_URL } from "../scripts/scrape-sbi.mjs";

const text = fs.readFileSync(new URL("./fixtures/sbi-2026-12-15.txt", import.meta.url), "utf8");
const now = new Date("2026-12-15T12:00:00Z");

test("parses the real SBI table, publication date, TT BUY column and per-100 units", () => {
  const entry = parseSbiText(text, now);
  assert.equal(entry.date, "2026-12-15");
  assert.equal(entry.publicationMinute, 12 * 60 + 35);
  assert.equal(entry.sourceUrl, SBI_URL);
  assert.equal(entry.rates.USD, 91.73);
  assert.equal(entry.rates.THB, 2.6);
  assert.equal(entry.rates.JPY, 0.563);
  assert.equal(entry.rates.BDT, 0);
  assert.equal(Object.keys(entry.rates).length, 30);
});

test("rejects HTML saved as .pdf, even if the server returned HTTP 200", () => {
  assert.throws(() => validatePdf(Buffer.from("<!DOCTYPE HTML><title>404 Not Found</title>")), /non-PDF/);
  assert.doesNotThrow(() => validatePdf(Buffer.from("%PDF-1.7\n")));
});

test("rejects missing, malformed, future and stale publication dates", () => {
  for (const invalid of [text.replace("15-12-2026", "31-02-2026"), text.replace("15-12-2026", "unknown")]) {
    assert.throws(() => parseSbiText(invalid, now), /date/i);
  }
  assert.throws(() => parseSbiText(text, new Date("2026-12-14T12:00:00Z")), /seven days/);
  assert.throws(() => parseSbiText(text, new Date("2026-12-23T12:00:00Z")), /seven days/);
  assert.equal(parseSbiText(text, new Date("2026-12-22T12:00:00Z")).date, "2026-12-15");
  assert.equal(parseSbiText(text, new Date("2027-01-15T12:00:00Z"), { historical: true }).date, "2026-12-15");
  assert.throws(() => parseSbiText(text, new Date("2026-12-14T12:00:00Z"), { historical: true }), /seven days/);
});

test("rejects table layout changes and incomplete or duplicate currency rows", () => {
  assert.throws(() => parseSbiText(text.replace("91.73", "N/A"), now), /Invalid SBI table row/);
  assert.throws(() => parseSbiText(text.replace("USD/INR", "XXX/INR"), now), /Incomplete/);
  assert.throws(() => parseSbiText(text.replace("THB/INR", "XXX/INR"), now), /Incomplete/);
  const usdLine = text.split("\n").find(line => line.includes("USD/INR"));
  assert.throws(() => parseSbiText(`${text}\n${usdLine}`, now), /Duplicate/);
});

test("keeps historical data and worker-compatible indexes; refuses older publications", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sbi-test-"));
  try {
    const prior = { date: "2026-12-07", sourcePath: "historical.pdf", rates: { USD: 92.4, THB: 2.6 } };
    fs.mkdirSync(path.join(root, "data/by-date"), { recursive: true });
    const priorFile = path.join(root, "data/by-date/2026-12-07.json");
    fs.writeFileSync(priorFile, JSON.stringify(prior));
    const pdf = Buffer.from("%PDF-1.7\n");
    const entry = parseSbiText(text, now);
    updateDataset(root, entry, pdf);
    const read = file => JSON.parse(fs.readFileSync(path.join(root, "data", file), "utf8"));
    assert.deepEqual(read("currency/USD.json"), [{ date: "2026-12-07", rate: 92.4 }, { date: "2026-12-15", rate: 91.73 }]);
    assert.deepEqual(read("latest.json").THB, { date: "2026-12-15", rate: 2.6 });
    assert.deepEqual(JSON.parse(fs.readFileSync(priorFile, "utf8")), prior);
    assert.deepEqual(fs.readFileSync(path.join(root, "data/pdf/2026-12-15.pdf")), pdf);
    const latestBefore = fs.readFileSync(path.join(root, "data/latest.json"));
    assert.throws(() => updateDataset(root, { ...entry, date: "2026-12-14" }, pdf), /older publication/);
    assert.throws(() => updateDataset(root, { ...entry, publicationMinute: 60 }, pdf), /older publication/);
    assert.deepEqual(fs.readFileSync(path.join(root, "data/latest.json")), latestBefore);
    updateDataset(root, { ...entry, date: "2026-12-08" }, pdf, { historical: true });
    assert.deepEqual(read("latest.json").USD, { date: "2026-12-15", rate: 91.73 });
    assert.deepEqual(read("currency/USD.json").map(row => row.date), ["2026-12-07", "2026-12-08", "2026-12-15"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
