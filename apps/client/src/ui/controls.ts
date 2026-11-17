import { h } from "./dom";

export const slider = (opts: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  format?: (v: number) => string;
  hint?: string;
  onInput: (v: number) => void;
}) => {
  const fmt = opts.format ?? ((v: number) => String(v));
  const out = h("output", null, fmt(opts.value));
  const input = h("input", {
    attrs: { type: "range", min: opts.min, max: opts.max, step: opts.step, value: opts.value, "aria-label": opts.label },
  });
  const paint = () => {
    const v = Number(input.value);
    input.style.setProperty("--fill", `${((v - opts.min) / (opts.max - opts.min)) * 100}%`);
    out.textContent = fmt(v);
  };
  input.addEventListener("input", () => {
    paint();
    opts.onInput(Number(input.value));
  });
  paint();
  return h("div", { class: "field" }, h("div", { class: "field-label" }, h("span", null, opts.label), out), input, opts.hint ? h("div", { class: "hint" }, opts.hint) : null);
};

export const segmented = <T extends string | number>(opts: {
  options: { value: T; label: string }[];
  value: T;
  full?: boolean;
  onChange: (v: T) => void;
}) => {
  const wrap = h("div", { class: `segmented${opts.full ? " full" : ""}`, attrs: { role: "radiogroup" } });
  const buttons = opts.options.map((o) => {
    const b = h(
      "button",
      {
        class: o.value === opts.value ? "on" : "",
        attrs: { type: "button", role: "radio", "aria-checked": o.value === opts.value },
        onclick: () => {
          for (const x of buttons) {
            x.classList.remove("on");
            x.setAttribute("aria-checked", "false");
          }
          b.classList.add("on");
          b.setAttribute("aria-checked", "true");
          opts.onChange(o.value);
        },
      },
      o.label,
    );
    return b;
  });
  wrap.append(...buttons);
  return wrap;
};

export const toggle = (value: boolean, onChange: (v: boolean) => void, label: string) => {
  const b = h("button", { class: `switch${value ? " on" : ""}`, attrs: { type: "button", role: "switch", "aria-checked": value, "aria-label": label } });
  b.addEventListener("click", () => {
    const on = !b.classList.contains("on");
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", String(on));
    onChange(on);
  });
  return b;
};

export const row = (label: string, control: HTMLElement, hint?: string) =>
  h("div", { class: "row" }, h("div", { class: "row-label" }, h("span", null, label), hint ? h("small", null, hint) : null), control);

export const field = (label: string, control: HTMLElement, hint?: string) =>
  h("div", { class: "field" }, h("div", { class: "field-label" }, h("span", null, label)), control, hint ? h("div", { class: "hint" }, hint) : null);
