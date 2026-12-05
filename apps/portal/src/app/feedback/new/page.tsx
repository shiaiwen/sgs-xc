import type { Metadata } from "next";
import { FeedbackAuthorContact } from "@/components/feedback-author-contact";
import { FeedbackForm } from "@/components/feedback-form";

export const metadata: Metadata = {
  title: "反馈与建议",
  description: "提交小抄 Bug 或功能需求，提交后可收藏专属链接查看处理进度。",
  alternates: { canonical: "/feedback/new" },
};

export default function FeedbackNewPage() {
  return (
    <main className="page-shell page-shell--narrow">
      <header className="page-shell__header">
        <h1 className="page-shell__title">反馈与建议</h1>
        <p className="page-shell__lead">
          建议留下常用邮箱并开启邮件通知，提交确认、问题答复和处理进展会直接发到邮箱。提交后也会获得专属进度链接，可随时查看最新状态。
        </p>
      </header>
      <FeedbackForm />
      <FeedbackAuthorContact />
    </main>
  );
}
