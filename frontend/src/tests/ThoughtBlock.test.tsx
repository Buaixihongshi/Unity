import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThoughtBlock } from "../components/ThoughtBlock";
import { ThoughtPreferenceControl } from "../lib/thoughtPreference";

describe("ThoughtBlock", () => {
  beforeEach(() => localStorage.setItem("unity.thought-view", "auto"));

  afterEach(() => vi.unstubAllGlobals());

  it("shows existing history immediately on every mount without waiting for a frame", () => {
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const thought = { content: "existing history", createdAt: "now" };
    const { container, rerender } = render(<ThoughtBlock key="first" thoughts={[thought]} />);
    expect(container.querySelector(".thought-presence")).toHaveClass("is-present");
    rerender(<ThoughtBlock key="second" thoughts={[thought]} />);
    expect(container.querySelector(".thought-presence")).toHaveClass("is-present");
  });

  it("animates live mounts and empty-to-content arrivals while preserving the row", () => {
    let nextFrame: FrameRequestCallback = () => {};
    vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => { nextFrame = callback; return 1; }));
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const thought = { id: 1, content: "new thought", createdAt: "now" };
    const { container, rerender } = render(<ThoughtBlock thoughts={[thought]} streaming />);
    expect(container.querySelector(".thought-presence")).not.toHaveClass("is-present");
    const row = container.querySelector(".thought-item");
    act(() => nextFrame(0));
    expect(container.querySelector(".thought-presence")).toHaveClass("is-present");
    expect(container.querySelector(".thought-item")).toBe(row);
    rerender(<ThoughtBlock key="empty" />);
    act(() => nextFrame(1));
    rerender(<ThoughtBlock key="empty" thoughts={[thought]} />);
    expect(container.querySelector(".thought-presence")).not.toHaveClass("is-present");
    act(() => nextFrame(2));
    expect(container.querySelector(".thought-presence")).toHaveClass("is-present");
  });

  it("omits a zero thought count for tool-only rounds", () => {
    render(<ThoughtBlock toolCalls={[{ toolName: "read_context", createdAt: "now", eventType: "tool.call" }]} />);
    expect(screen.getByRole("button", { name: "展开思考过程" })).not.toHaveTextContent("0 条");
    fireEvent.click(screen.getByRole("button", { name: "含工具 · 1" }));
    expect(screen.getByText("read_context")).toBeInTheDocument();
  });

  it("applies changed preferences to manually opened blocks and restores hidden blocks", () => {
    const thought = { id: 1, content: "text", createdAt: "now" };
    const { container } = render(<><ThoughtPreferenceControl /><ThoughtBlock thoughts={[thought]} streaming /></>);
    const row = container.querySelector(".thought-item");
    fireEvent.click(screen.getByRole("button", { name: "折叠思考过程" }));
    fireEvent.click(screen.getByRole("button", { name: "展开思考过程" }));
    fireEvent.change(screen.getByLabelText("思考流显示"), { target: { value: "collapsed" } });
    expect(screen.getByRole("button", { name: "展开思考过程" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.change(screen.getByLabelText("思考流显示"), { target: { value: "hidden" } });
    expect(screen.queryByRole("button", { name: /思考过程/ })).toBeNull();
    expect(container.querySelector(".thought-presence")).toHaveAttribute("inert");
    fireEvent.change(screen.getByLabelText("思考流显示"), { target: { value: "auto" } });
    expect(screen.getByRole("button", { name: "折叠思考过程" })).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".thought-item")).toBe(row);
  });

  it("auto opens for thinking, keeps text nodes during updates and folds for reply", () => {
    const thought = { id: 1, content: "first", createdAt: "2026-04-25T00:00:00Z" };
    const { rerender, container } = render(<ThoughtBlock thoughts={[thought]} streaming />);
    expect(screen.getByRole("button", { name: "折叠思考过程" })).toHaveAttribute("aria-expanded", "true");
    const row = container.querySelector(".thought-item");
    rerender(<ThoughtBlock thoughts={[{ ...thought, content: "first second" }]} streaming />);
    expect(container.querySelector(".thought-item")).toBe(row);
    rerender(<ThoughtBlock thoughts={[thought]} streaming replying />);
    expect(screen.getByRole("button", { name: "展开思考过程" })).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".thought-item")).toBe(row);
  });

  it("preserves manual choice through reply and allows rapid reversals", () => {
    const props = { thoughts: [{ content: "text", createdAt: "now" }], streaming: true };
    const { rerender, container } = render(<ThoughtBlock {...props} />);
    const row = container.querySelector(".thought-item");
    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole("button", { name: /思考过程/ }));
    expect(screen.getByRole("button", { name: "展开思考过程" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "展开思考过程" }));
    rerender(<ThoughtBlock {...props} replying />);
    expect(screen.getByRole("button", { name: "折叠思考过程" })).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".thought-item")).toBe(row);
  });

  it("does not steal scroll after the user goes up, and can jump to latest", () => {
    const thought = { content: "text", createdAt: "now" };
    const { rerender } = render(<ThoughtBlock thoughts={[thought]} streaming />);
    const list = screen.getByRole("list");
    Object.defineProperties(list, { scrollHeight: { value: 1000, configurable: true }, clientHeight: { value: 132, configurable: true } });
    list.scrollTop = 100;
    fireEvent.scroll(list);
    rerender(<ThoughtBlock thoughts={[{ ...thought, content: "text plus" }]} streaming />);
    expect(list.scrollTop).toBe(100);
    fireEvent.click(screen.getByRole("button", { name: "↓ 回到最新" }));
    expect(list.scrollTop).toBe(1000);
  });

  it("does not expose an empty disclosure", () => {
    render(<ThoughtBlock thoughts={[]} toolCalls={[]} />);
    expect(screen.queryByRole("button", { name: "展开思考过程" })).toBeNull();
  });

  it("defaults to collapsed and shows the thought count + preview", () => {
    render(
      <ThoughtBlock
        thoughts={[
          {
            content: "先判断",
            kind: "reasoning",
            createdAt: "2026-04-25T00:00:00Z",
          },
        ]}
      />,
    );

    const toggle = screen.getByRole("button", { name: "展开思考过程" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("思考过程");
    expect(toggle).toHaveTextContent("· 1 条");
    expect(toggle).toHaveTextContent("先判断");
    expect(screen.getByRole("button", { name: "展开思考过程" })).toHaveAttribute("aria-expanded", "false");
  });

  it("toggles expanded state and renders plain thought entries", () => {
    render(
      <ThoughtBlock
        thoughts={[
          {
            content: "**不渲染 markdown**",
            kind: "plan",
            createdAt: "2026-04-25T00:00:00Z",
          },
          {
            content: "无 kind",
            createdAt: "2026-04-25T00:00:01Z",
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "展开思考过程" }));

    const toggle = screen.getByRole("button", { name: "折叠思考过程" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByText("plan")).toBeNull();
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent(/^\*\*不渲染 markdown\*\*$/);
    expect(screen.getByText("**不渲染 markdown**")).toBeInTheDocument();
    expect(within(screen.getByRole("list")).getByText("无 kind")).toBeInTheDocument();
  });

  it("hides the 含工具 toggle when no tool calls are present", () => {
    render(
      <ThoughtBlock
        thoughts={[
          {
            content: "先判断",
            kind: "reasoning",
            createdAt: "2026-04-25T00:00:00Z",
          },
        ]}
        toolCalls={[]}
      />,
    );

    expect(screen.queryByRole("button", { name: /含工具/ })).toBeNull();
  });

  it("shows 含工具 toggle and merges tool calls by timestamp when enabled", () => {
    render(
      <ThoughtBlock
        thoughts={[
          {
            content: "先看一眼上下文",
            kind: "plan",
            createdAt: "2026-04-25T00:00:00Z",
          },
          {
            content: "决定调用工具",
            kind: "decision",
            createdAt: "2026-04-25T00:00:02Z",
          },
        ]}
        toolCalls={[
          {
            toolName: "read_context",
            summary: "scope=conversation",
            createdAt: "2026-04-25T00:00:01Z",
            eventType: "tool.call",
          },
        ]}
      />,
    );

    const toolsToggle = screen.getByRole("button", { name: /含工具 · 1/ });
    expect(toolsToggle).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(toolsToggle);

    expect(screen.getByRole("button", { name: "折叠思考过程" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    expect(screen.getByText("tool")).toBeInTheDocument();
    expect(screen.getByText("read_context")).toBeInTheDocument();
    expect(screen.getByText(/scope=conversation/)).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "纯思考" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const items = screen
      .getAllByRole("listitem")
      .map((li) => li.textContent ?? "");
    expect(items).toHaveLength(3);
    expect(items[0]).toContain("先看一眼上下文");
    expect(items[1]).toContain("read_context");
    expect(items[2]).toContain("决定调用工具");
  });
});
