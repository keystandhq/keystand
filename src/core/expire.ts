// The proof of a revoke that is an expiry (revoke.expire: a site with no delete). The key itself must stop working, and
// only the API saying 401 twice in a row says so: a 403 is also a permission, a plan, a rate rule or a bot wall, and one
// 401 is also a hiccup. The caller has already seen the key answer 2xx before anything was pressed.
export async function expiredProof(
  status: () => Promise<number | null>,
  wait: (ms: number) => Promise<void>,
  looks = 14,
): Promise<boolean> {
  let inARow = 0;
  for (let i = 0; i < looks; i++) {
    if (i) await wait(5000);
    inARow = await status() === 401 ? inARow + 1 : 0;
    if (inARow >= 2) return true;
  }
  return false;
}
