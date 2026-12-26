import { describe, it, expect, beforeEach } from "vitest";
import "fake-indexeddb/auto";
import { claimLocalDataOwner, clearLocalDataOnSignOut } from "./data-owner";
import { addBill, getAllBills, clearAllData } from "./local-db";

describe("claimLocalDataOwner (guards regression: cross-user local data mixing)", () => {
  beforeEach(async () => {
    await clearAllData();
    localStorage.clear();
  });

  it("adopts legacy data for the first identity", async () => {
    await addBill({ id: "b1" } as never);
    expect(await claimLocalDataOwner("userA")).toBe("claimed");
    expect(await getAllBills()).toHaveLength(1);
  });

  it("keeps data for the same identity", async () => {
    await claimLocalDataOwner("userA");
    await addBill({ id: "b1" } as never);
    expect(await claimLocalDataOwner("userA")).toBe("unchanged");
    expect(await getAllBills()).toHaveLength(1);
  });

  it("wipes data when a different identity signs in", async () => {
    await claimLocalDataOwner("userA");
    await addBill({ id: "b1" } as never);
    localStorage.setItem(
      "bb:draftSavedRows:v1",
      JSON.stringify({ personal: { "draft-1": ["row-1"] } }),
    );
    expect(await claimLocalDataOwner("userB")).toBe("switched");
    expect(await getAllBills()).toHaveLength(0);
    expect(localStorage.getItem("bb:draftSavedRows:v1")).toBeNull();
  });

  it("clears bb:draftSavedRows:v1 on sign-out", async () => {
    await claimLocalDataOwner("userA");
    localStorage.setItem(
      "bb:draftSavedRows:v1",
      JSON.stringify({ personal: { "draft-1": ["row-1"] } }),
    );
    await clearLocalDataOnSignOut();
    expect(localStorage.getItem("bb:draftSavedRows:v1")).toBeNull();
  });
});
