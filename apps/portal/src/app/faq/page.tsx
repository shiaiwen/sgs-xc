import type { Metadata } from "next";
import { FaqView } from "./faq-view";

export const metadata: Metadata = {
  title: "常见问题",
  description: "小抄使用说明和常见问题。",
  alternates: { canonical: "/faq" },
};

export default function FaqPage() {
  return <FaqView />;
}
