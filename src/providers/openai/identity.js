/** Which account an access token really belongs to. Slot names say nothing about that. */
export function identity(token) {
  if (typeof token !== "string" || !token.includes(".")) return undefined;
  try {
    const claim = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    const auth = claim?.["https://api.openai.com/auth"];
    return {
      account: auth?.chatgpt_account_id,
      email: claim?.["https://api.openai.com/profile"]?.email,
      plan: auth?.chatgpt_plan_type,
    };
  } catch {
    return undefined;
  }
}
