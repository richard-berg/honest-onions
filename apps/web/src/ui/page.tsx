import { useLayoutEffect, type ReactNode } from "react";

/** A screen: its heading, and the document title to match. */
export function Page({ title, children }: { title: string; children: ReactNode }) {
  useLayoutEffect(() => {
    document.title = `${title} · Honest Onions`;
  }, [title]);
  return (
    <>
      <h1>{title}</h1>
      {children}
    </>
  );
}
