import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CleanAuthCard } from "./clean-auth-card";

const mocks = vi.hoisted(() => ({
  isLocalModePreferred: vi.fn(() => false),
  setLocalModePreferred: vi.fn(),
  hasLocalPassword: vi.fn(() => false),
  unlockLocalVault: vi.fn(async () => true),
  setLocalPassword: vi.fn(async () => undefined),
  cloudAuthenticated: { value: false },
  push: vi.fn(),
}));

vi.mock("@convex-dev/auth/react", () => ({
  useConvexAuth: () => ({
    isLoading: false,
    isAuthenticated: mocks.cloudAuthenticated.value,
  }),
  useAuthActions: () => ({ signIn: vi.fn(), signOut: vi.fn() }),
  useAuthToken: () => null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: vi.fn() }),
}));
vi.mock("@/components/pro-tips/pro-tips-card", () => ({
  ProTipsCard: () => null,
}));
vi.mock("./convex-password-auth-form", () => ({
  ConvexPasswordAuthForm: () => <div data-testid="cloud-auth-form" />,
}));
vi.mock("./forgot-password-form", () => ({
  ForgotPasswordForm: () => <div />,
}));
vi.mock("@/lib/auth/local-lock", () => ({
  hasLocalPassword: mocks.hasLocalPassword,
  isLocalModePreferred: mocks.isLocalModePreferred,
  setLocalModePreferred: mocks.setLocalModePreferred,
  unlockLocalVault: mocks.unlockLocalVault,
  setLocalPassword: mocks.setLocalPassword,
}));

function renderCard() {
  return render(<CleanAuthCard initialFlow="signIn" redirectTo="/dashboard" />);
}

describe("CleanAuthCard device-lock gating", () => {
  beforeEach(() => {
    mocks.isLocalModePreferred.mockReturnValue(false);
    mocks.hasLocalPassword.mockReturnValue(false);
    mocks.unlockLocalVault.mockResolvedValue(true);
    mocks.cloudAuthenticated.value = false;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("shows the cloud sign-in form when no device lock is configured", () => {
    renderCard();

    expect(screen.getByTestId("cloud-auth-form")).toBeTruthy();
    expect(screen.queryByText(/unlock local vault/i)).toBeNull();
  });

  it("shows the local unlock screen when a device lock exists and the cloud session is authenticated", () => {
    mocks.hasLocalPassword.mockReturnValue(true);
    mocks.cloudAuthenticated.value = true;

    renderCard();

    expect(screen.getByRole("heading", { name: /unlock local vault/i })).toBeTruthy();
    expect(screen.queryByTestId("cloud-auth-form")).toBeNull();
    // The cloud form is pointless once the cloud session is valid.
    expect(screen.queryByText(/switch to cloud account login/i)).toBeNull();
  });

  it("shows the unlock screen when local mode is preferred and a device lock exists", () => {
    mocks.hasLocalPassword.mockReturnValue(true);
    mocks.isLocalModePreferred.mockReturnValue(true);

    renderCard();

    expect(screen.getByRole("heading", { name: /unlock local vault/i })).toBeTruthy();
    expect(screen.getByText(/switch to cloud account login/i)).toBeTruthy();
    expect(screen.queryByTestId("cloud-auth-form")).toBeNull();
  });

  it("unlocking a device lock on top of a cloud session does not switch the user to local mode", async () => {
    mocks.hasLocalPassword.mockReturnValue(true);
    mocks.cloudAuthenticated.value = true;

    renderCard();

    fireEvent.change(screen.getByLabelText(/master password/i), {
      target: { value: "1234" },
    });
    fireEvent.click(screen.getByRole("button", { name: /unlock budget/i }));

    await waitFor(() => {
      expect(mocks.push).toHaveBeenCalledWith("/dashboard");
    });
    expect(mocks.setLocalModePreferred).not.toHaveBeenCalled();
  });
});
