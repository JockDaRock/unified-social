/** "1 post" / "2 posts". Pass `many` for irregular plurals ("reply" → "replies"). */
export const plural = (n, one, many = `${one}s`) =>
  `${typeof n === "number" ? n.toLocaleString("en-US") : n} ${n === 1 ? one : many}`;
