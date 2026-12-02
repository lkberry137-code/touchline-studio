/**
 * Lightweight Football Manager HTML export parser.
 * Converts FM's `Ctrl+P -> Web Page (.html)` tables into compact markdown tables
 * so Gemini can read league standings, squad stats, fixtures, and transfers accurately.
 */

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&pound;/gi, "£")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)));
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export interface UploadedFmFile {
  name: string;
  content: string;
}

export function parseFmExports(files: UploadedFmFile[]): string {
  if (!files || files.length === 0) return "";

  const sections: string[] = [];

  for (const file of files) {
    const raw = file.content || "";
    const rowMatches = raw.match(/<tr[\s\S]*?<\/tr>/gi);

    if (rowMatches && rowMatches.length > 0) {
      const rows: string[][] = [];
      for (const tr of rowMatches) {
        const cellMatches = tr.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi);
        if (!cellMatches) continue;
        const cells = cellMatches.map((c) => stripTags(c));
        if (cells.some((c) => c.length > 0)) {
          rows.push(cells);
        }
      }

      if (rows.length > 0) {
        // Keep up to 45 rows per table to stay crisp in prompt context
        const trimmed = rows.slice(0, 45);
        const mdLines = trimmed.map((r) => `| ${r.join(" | ")} |`);
        sections.push(`### FM Export: ${file.name}\n${mdLines.join("\n")}`);
        continue;
      }
    }

    // Fallback for plain text / markdown / RTF notes
    const plain = stripTags(raw).slice(0, 6000);
    if (plain) {
      sections.push(`### Save Note: ${file.name}\n${plain}`);
    }
  }

  return sections.join("\n\n");
}
