// Stands in for `cloudflare:workers`, which only the Workers runtime has.
export class DurableObject {
  constructor(
    protected ctx: unknown,
    protected env: unknown,
  ) {}
}
