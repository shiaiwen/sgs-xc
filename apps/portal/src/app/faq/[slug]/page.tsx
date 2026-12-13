import type { Metadata } from "next";
import { FaqView } from "../faq-view";
import { getFaqDocument, getFaqSlugs } from "@/lib/faq";

type Props = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return getFaqSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const document = getFaqDocument(slug);
  if (!document) return {};
  return {
    title: document.title,
    description: document.description,
    alternates: { canonical: `/faq/${slug}` },
    openGraph: {
      title: document.title,
      description: document.description,
      type: "article",
      url: `/faq/${slug}`,
    },
  };
}

export default async function FaqDocumentPage({ params }: Props) {
  const { slug } = await params;
  return <FaqView slug={slug} />;
}
