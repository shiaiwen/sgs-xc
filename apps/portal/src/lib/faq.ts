import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";

const documentsDir = path.join(process.cwd(), "content", "faq");

export type FaqDocument = {
  slug: string;
  title: string;
  description: string;
  content: string;
};

export function getFaqSlugs(): string[] {
  if (!fs.existsSync(documentsDir)) return [];
  return fs.readdirSync(documentsDir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -3))
    .sort();
}

export function getFaqDocument(slug: string): FaqDocument | null {
  if (!getFaqSlugs().includes(slug)) return null;
  const raw = fs.readFileSync(path.join(documentsDir, `${slug}.md`), "utf8");
  const { data, content } = matter(raw);
  return {
    slug,
    title: String(data.title || slug),
    description: String(data.description || ""),
    content,
  };
}

export function getFaqDocuments(): FaqDocument[] {
  return getFaqSlugs()
    .map(getFaqDocument)
    .filter((document): document is FaqDocument => document !== null);
}
