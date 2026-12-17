// What a page says of the registry's 429.
export const tooManyRequests = (seconds: number) =>
  `Too many requests. Please try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
