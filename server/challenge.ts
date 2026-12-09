/**
 * Human-verification pages.
 *
 * Bot checks (Cloudflare Turnstile, reCAPTCHA, hCaptcha, Amazon WAF) need a
 * real browser and a person. A server-side proxy cannot pass them, so the app
 * names the check and offers a direct link instead of a broken page.
 */

export interface ChallengeInfo {
  vendor: string;
  detail: string;
}

const STRONG_TITLES =
  /just a moment|attention required|checking your browser|verify(?:ing)? you are human|are you a robot|robot check|human verification|bot verification/i;

const WEAK_TITLES =
  /security check|checking if the site connection is secure|access denied|unusual traffic/i;

const CHALLENGE_BODY = /unusual traffic|are you a robot|robot check|verify you are human/i;

const CLOUDFLARE_PAGE =
  /cdn-cgi\/challenge-platform|window\._cf_chl_|challenge-form|cf-challenge|challenges\.cloudflare\.com/i;

const CAPTCHA_PAGE = /g-recaptcha|hcaptcha|h-captcha|recaptcha\/api|cf-turnstile/i;

function titleOf(html: string): string {
  const match = /<title[^>]*>([\s\S]{0,160}?)<\/title>/i.exec(html);
  return (match?.[1] ?? "").replace(/\s+/g, " ").trim();
}

function hostOf(target: string): string {
  try {
    return new URL(target).hostname;
  } catch {
    return target;
  }
}

export function detectChallenge(
  status: number,
  headers: Headers,
  html: string,
  target: string,
): ChallengeInfo | null {
  if (!html || html.length > 600_000) return null;
  const host = hostOf(target);

  const mitigated = (headers.get("cf-mitigated") ?? "").toLowerCase();
  if (mitigated === "challenge" || mitigated === "managed-challenge") {
    return {
      vendor: "Cloudflare",
      detail: `Cloudflare showed a human check for ${host} instead of the page.`,
    };
  }

  const aws = (headers.get("x-amzn-waf-action") ?? "").toLowerCase();
  if (aws === "captcha" || aws === "challenge") {
    return { vendor: "Amazon WAF", detail: `${host} showed a CAPTCHA challenge.` };
  }

  const title = titleOf(html);
  const strongTitle = STRONG_TITLES.test(title);
  const weakTitle = WEAK_TITLES.test(title);
  const cloudflareHit = CLOUDFLARE_PAGE.test(html);
  const captchaHit = CAPTCHA_PAGE.test(html);

  if (
    (cloudflareHit || /cloudflare/i.test(title)) &&
    (strongTitle || weakTitle || status === 403 || status === 503)
  ) {
    const blocked = /attention required|access denied|you have been blocked|sorry, you have been blocked/i.test(
      title,
    );
    return {
      vendor: "Cloudflare",
      detail: blocked
        ? `Cloudflare blocked the proxy on ${host} as automated traffic.`
        : `Cloudflare showed a bot check (Turnstile) for ${host} instead of the page.`,
    };
  }

  // A weak title alone (e.g. "Security check settings") is not a bot check.
  if (strongTitle || (weakTitle && (status >= 400 || captchaHit))) {
    return {
      vendor: "Bot check",
      detail: `${host} showed a bot check page ("${title || "no title"}") instead of the page.`,
    };
  }

  if (captchaHit && (status >= 400 || CHALLENGE_BODY.test(html))) {
    return { vendor: "CAPTCHA", detail: `${host} answered with a CAPTCHA challenge (HTTP ${status}).` };
  }

  return null;
}
