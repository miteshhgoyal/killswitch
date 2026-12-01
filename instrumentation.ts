export async function register(): Promise<void> {
  // Application startup hook: fail-fast env validation + Kill Switch runner (Node runtime only).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startKillSwitch } = await import("./src/lib/killswitch/background");
    await startKillSwitch();
  }
}
