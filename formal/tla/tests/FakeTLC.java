package tlc2;
// Test double for hostile/truncated process output, never used by model proofs.
class TLC {
  public static void main(String[] args) {
    String mode = System.getenv("TLC_TEST_MODE");
    System.out.println("TLC2 Version 2.19 of 08 August 2024 (rev: test)");
    System.out.println("Error: Invariant InvSummaryCoversOrders is violated.");
    System.out.println("Error: The behavior up to this point is:");
    System.out.println("State 1: <Initial predicate>\nx = 0\nState 2: <Step>\nx = 1");
    if (!"truncated".equals(mode)) {
      System.out.println("2 states generated, 2 distinct states found, 0 states left on queue.");
      System.out.println("Finished in 00s at (2026-12-07 00:00:00)");
    }
    if ("runtime".equals(mode)) System.err.println("Fatal error: java.lang.RuntimeException: injected worker failure");
    System.exit("wrong-exit".equals(mode) ? 1 : 12);
  }
}
