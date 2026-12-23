import { expect, test } from '@playwright/test';

export async function devSignIn(page, name, emailPrefix) {
  const { baseURL } = test.info().project.use;
  // Sign in before loading a page so the login island cannot start a competing redirect.
  const response = await page.request.post('/api/auth/dev-login', {
    data: { name, email: `${emailPrefix}-${crypto.randomUUID()}@example.com` },
    headers: { origin: new URL(baseURL).origin },
  });
  await expect(response).toBeOK();
  return (await response.json()).user;
}

export async function waitForTransitions(page) {
  await page.evaluate(async () => {
    // Audit the settled UI after theme, layout, or focus changes.
    await Promise.allSettled(
      document.getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((transition) => transition.finished),
    );
  });
}
