// Only a public form identifier may leave the page. Never forward the current
// pathname, query, fragment, session data, application ID or applicant's answers.
export function publicFormLink(href: string, slug: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) return null;
  const url = new URL(href);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return `${url.origin}/f/${slug}`;
}

export async function copyText(value: string, browser: Pick<Navigator, "clipboard">): Promise<boolean> {
  try {
    await browser.clipboard.writeText(value);
    return true;
  } catch {
    // Clipboard access can be denied by the browser, OS or embedding page.
    return false;
  }
}
