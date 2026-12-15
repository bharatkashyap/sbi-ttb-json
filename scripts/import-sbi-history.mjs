import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseSbiText, validatePdf, updateDataset } from "./scrape-sbi.mjs";

// One-time recovery from original archived SBI PDFs, not a scheduled dependency.
export function importHistoricalPdfs(root, directory, archiveBaseUrl, now = new Date()) {
  if (!archiveBaseUrl.startsWith("https://")) throw new Error("An HTTPS archive provenance URL is required");
  const entries = new Map();
  for (const name of fs.readdirSync(directory).filter(name => name.endsWith(".pdf")).sort()) {
    const file = path.join(directory, name);
    const pdf = fs.readFileSync(file);
    validatePdf(pdf);
    const text = execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
    const entry = {
      ...parseSbiText(text, now, { historical: true }),
      archiveUrl: `${archiveBaseUrl.replace(/\/+$/, "")}/${encodeURIComponent(name)}`,
      pdfSha256: createHash("sha256").update(pdf).digest("hex"),
    };
    const previous = entries.get(entry.date);
    if (!previous || entry.publicationMinute > previous.entry.publicationMinute) entries.set(entry.date, { entry, pdf });
  }
  if (!entries.size) throw new Error("No SBI PDFs found for recovery");
  // Parse every source before writing anything. Existing publication dates are
  // retained; a recovery cannot silently replace previously published rates.
  const imported = [];
  for (const date of [...entries.keys()].sort()) {
    if (fs.existsSync(path.join(root, "data", "by-date", `${date}.json`))) {
      throw new Error(`Recovery would overwrite existing date ${date}`);
    }
  }
  for (const date of [...entries.keys()].sort()) {
    const { entry, pdf } = entries.get(date);
    updateDataset(root, entry, pdf, { historical: true });
    imported.push({ date, publicationMinute: entry.publicationMinute, currencies: Object.keys(entry.rates).length });
  }
  return imported;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2] || !process.argv[3]) throw new Error("Usage: node scripts/import-sbi-history.mjs <pdf-directory> <archive-base-url>");
  console.log(JSON.stringify(importHistoricalPdfs(process.cwd(), process.argv[2], process.argv[3]), null, 2));
}
