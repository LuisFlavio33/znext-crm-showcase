// Módulo 10B, Tarefa 18: calendário do portal. Teclado, rótulos acessíveis nos três idiomas, dia sem horário e mês vazio.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ptBR from "../src/i18n/messages/pt-BR.json";
import en from "../src/i18n/messages/en.json";
import es from "../src/i18n/messages/es.json";
import { BookingCalendar } from "../src/components/booking-portal/booking-calendar";

afterEach(cleanup);

const MESSAGES = { "pt-BR": ptBR, en, es } as const;
type Loc = keyof typeof MESSAGES;
// 17/12/2026 é uma quinta-feira; 1º de dezembro caiu numa terça.
const TODAY = "2026-12-17";
const ENABLED = ["2026-12-10", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-28"];

function Harness({ locale = "pt-BR", initialMonth = "2026-12", enabled = ENABLED, selected = null, loading = false, onSelect = () => undefined, onMonth = () => undefined }: {
  locale?: Loc;
  initialMonth?: string;
  enabled?: string[];
  selected?: string | null;
  loading?: boolean;
  onSelect?: (d: string) => void;
  onMonth?: (m: string) => void;
}) {
  const [month, setMonth] = useState(initialMonth);
  return (
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <BookingCalendar
        month={month}
        today={TODAY}
        enabledDays={new Set(enabled)}
        selected={selected}
        loading={loading}
        locale={locale}
        onSelect={onSelect}
        onMonth={m => {
          onMonth(m);
          setMonth(m);
        }}
      />
    </NextIntlClientProvider>
  );
}

const btn = (day: string) => document.querySelector<HTMLButtonElement>(`button[data-day="${day}"]`)!;
const cellOf = (day: string) => btn(day).closest<HTMLElement>('[role="gridcell"]')!;
const key = (day: string, k: string) => fireEvent.keyDown(btn(day), { key: k });

describe("estrutura e rótulos", () => {
  it("é uma grade com 7 cabeçalhos, o mês no título e um botão por dia", () => {
    render(<Harness />);
    const grid = screen.getByRole("grid");
    expect(grid.getAttribute("aria-labelledby")).toBeTruthy();
    expect(document.getElementById(grid.getAttribute("aria-labelledby")!)?.textContent).toBe("dezembro de 2026");
    expect(screen.getAllByRole("columnheader")).toHaveLength(7);
    expect(document.querySelectorAll("button[data-day]")).toHaveLength(31);
    expect(btn("2026-12-01")).toBeTruthy();
    expect(btn("2026-12-31")).toBeTruthy();
  });

  it("a semana começa no domingo em pt-BR e en e na segunda em es", () => {
    render(<Harness locale="pt-BR" />);
    expect(screen.getAllByRole("columnheader")[0]!.textContent).toMatch(/^dom/i);
    cleanup();
    render(<Harness locale="en" />);
    expect(screen.getAllByRole("columnheader")[0]!.textContent).toMatch(/^sun/i);
    cleanup();
    render(<Harness locale="es" />);
    expect(screen.getAllByRole("columnheader")[0]!.textContent).toMatch(/^lun/i);
  });

  it("os rótulos de cada dia dizem a data e se há horários, nos três idiomas", () => {
    render(<Harness locale="pt-BR" />);
    expect(btn("2026-12-17").getAttribute("aria-label")).toBe("17 de dezembro, horários disponíveis");
    expect(btn("2026-12-19").getAttribute("aria-label")).toBe("19 de dezembro, sem horários");
    expect(screen.getByRole("button", { name: "Mês anterior" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Próximo mês" })).toBeTruthy();
    cleanup();
    render(<Harness locale="es" />);
    expect(btn("2026-12-17").getAttribute("aria-label")).toBe("17 de diciembre, horarios disponibles");
    expect(btn("2026-12-19").getAttribute("aria-label")).toBe("19 de diciembre, sin horarios");
    expect(document.querySelector("[role=grid]")!.getAttribute("aria-labelledby")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mes anterior" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mes siguiente" })).toBeTruthy();
    cleanup();
    render(<Harness locale="en" />);
    expect(btn("2026-12-17").getAttribute("aria-label")).toBe("December 17, times available");
    expect(btn("2026-12-19").getAttribute("aria-label")).toBe("December 19, no times");
    expect(screen.getByRole("button", { name: "Previous month" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next month" })).toBeTruthy();
    expect(document.getElementById(screen.getByRole("grid").getAttribute("aria-labelledby")!)?.textContent).toBe("December 2026");
  });

  it("hoje leva aria-current e dia selecionado leva aria-selected só ele", () => {
    render(<Harness selected="2026-12-21" />);
    expect(btn("2026-12-17").getAttribute("aria-current")).toBe("date");
    expect(btn("2026-12-18").getAttribute("aria-current")).toBeNull();
    expect(cellOf("2026-12-21").getAttribute("aria-selected")).toBe("true");
    expect(cellOf("2026-12-22").getAttribute("aria-selected")).toBe("false");
    expect(document.querySelectorAll('[role="gridcell"][aria-selected="true"]')).toHaveLength(1);
  });

  it("dia sem horário, dia que já passou e dia fora da lista ficam desabilitados", () => {
    render(<Harness />);
    expect(btn("2026-12-18").getAttribute("aria-disabled")).toBe("false");
    expect(btn("2026-12-19").getAttribute("aria-disabled")).toBe("true");
    // 10/12 está na lista do servidor mas já passou: o portal não o oferece.
    expect(btn("2026-12-10").getAttribute("aria-disabled")).toBe("true");
    expect(btn("2026-12-10").getAttribute("aria-label")).toMatch(/sem horários/);
  });

  it("vale para 360 px: grade de 7 colunas sem larguras fixas", () => {
    const { container } = render(<Harness />);
    const grid = screen.getByRole("grid");
    expect(grid.className).toMatch(/\bgrid-cols-7\b/);
    expect(grid.className).toMatch(/\bw-full\b/);
    expect(container.innerHTML).not.toMatch(/\b(?:min-)?w-\[\d+px\]/);
    expect(container.innerHTML).not.toMatch(/overflow-x-(?:auto|scroll)/);
    for (const b of document.querySelectorAll("button[data-day]")) expect(b.className).toMatch(/\bmin-w-0\b/);
  });
});

describe("seleção", () => {
  it("clique em dia disponível seleciona; em dia sem horário não faz nada", () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    fireEvent.click(btn("2026-12-19"));
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(btn("2026-12-21"));
    expect(onSelect).toHaveBeenCalledWith("2026-12-21");
  });

  it("Enter e Espaço selecionam o dia em foco; em dia desabilitado não", () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    btn("2026-12-21").focus();
    key("2026-12-21", "Enter");
    expect(onSelect).toHaveBeenLastCalledWith("2026-12-21");
    key("2026-12-22", " ");
    expect(onSelect).toHaveBeenLastCalledWith("2026-12-22");
    onSelect.mockClear();
    key("2026-12-19", "Enter");
    key("2026-12-19", " ");
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("teclado", () => {
  it("só um dia entra na ordem do Tab: o selecionado, senão o primeiro com horário", () => {
    render(<Harness />);
    const stops = [...document.querySelectorAll<HTMLButtonElement>("button[data-day]")].filter(b => b.tabIndex === 0).map(b => b.dataset.day);
    expect(stops).toEqual(["2026-12-17"]);
    cleanup();
    render(<Harness selected="2026-12-22" />);
    const stops2 = [...document.querySelectorAll<HTMLButtonElement>("button[data-day]")].filter(b => b.tabIndex === 0).map(b => b.dataset.day);
    expect(stops2).toEqual(["2026-12-22"]);
  });

  it("setas movem o foco por dia e por semana, e passam por dias sem horário", () => {
    render(<Harness />);
    btn("2026-12-17").focus();
    key("2026-12-17", "ArrowRight");
    expect(document.activeElement).toBe(btn("2026-12-18"));
    key("2026-12-18", "ArrowRight");
    expect(document.activeElement).toBe(btn("2026-12-19"));
    key("2026-12-19", "ArrowLeft");
    expect(document.activeElement).toBe(btn("2026-12-18"));
    key("2026-12-18", "ArrowDown");
    expect(document.activeElement).toBe(btn("2026-12-25"));
    key("2026-12-25", "ArrowUp");
    expect(document.activeElement).toBe(btn("2026-12-18"));
    // O dia onde o foco parou passa a ser a parada do Tab.
    expect(btn("2026-12-18").tabIndex).toBe(0);
    expect(btn("2026-12-17").tabIndex).toBe(-1);
  });

  it("Home e End vão ao começo e ao fim da semana (domingo a sábado em pt-BR, segunda a domingo em es)", () => {
    render(<Harness locale="pt-BR" />);
    btn("2026-12-17").focus();
    key("2026-12-17", "Home");
    expect(document.activeElement).toBe(btn("2026-12-13"));
    key("2026-12-13", "End");
    expect(document.activeElement).toBe(btn("2026-12-19"));
    cleanup();
    render(<Harness locale="es" />);
    btn("2026-12-17").focus();
    key("2026-12-17", "Home");
    expect(document.activeElement).toBe(btn("2026-12-14"));
    key("2026-12-14", "End");
    expect(document.activeElement).toBe(btn("2026-12-20"));
  });

  it("PageDown vai ao mesmo dia do mês seguinte e avisa onMonth; PageUp volta", () => {
    const onMonth = vi.fn();
    render(<Harness onMonth={onMonth} />);
    btn("2026-12-17").focus();
    key("2026-12-17", "PageDown");
    expect(onMonth).toHaveBeenLastCalledWith("2027-01");
    expect(document.activeElement).toBe(btn("2027-01-17"));
    key("2027-01-17", "PageUp");
    expect(onMonth).toHaveBeenLastCalledWith("2026-12");
    expect(document.activeElement).toBe(btn("2026-12-17"));
  });

  it("PageDown num dia 31 cai no último dia do mês curto", () => {
    render(<Harness initialMonth="2027-01" />);
    btn("2027-01-31").focus();
    key("2027-01-31", "PageDown");
    expect(document.activeElement).toBe(btn("2027-02-28"));
  });

  it("não deixa voltar para antes do mês de hoje", () => {
    const onMonth = vi.fn();
    render(<Harness onMonth={onMonth} />);
    btn("2026-12-01").focus();
    key("2026-12-01", "PageUp");
    key("2026-12-01", "ArrowLeft");
    key("2026-12-01", "ArrowUp");
    expect(onMonth).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(btn("2026-12-01"));
  });

  it("a seta no último dia do mês passa para o mês seguinte", () => {
    const onMonth = vi.fn();
    render(<Harness onMonth={onMonth} />);
    btn("2026-12-31").focus();
    key("2026-12-31", "ArrowRight");
    expect(onMonth).toHaveBeenLastCalledWith("2027-01");
    expect(document.activeElement).toBe(btn("2027-01-01"));
  });
});

describe("mês", () => {
  it("as setas do cabeçalho mudam o mês e a de voltar fica desabilitada no mês de hoje", () => {
    const onMonth = vi.fn();
    render(<Harness onMonth={onMonth} />);
    const prev = screen.getByRole("button", { name: "Mês anterior" }) as HTMLButtonElement;
    expect(prev.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Próximo mês" }));
    expect(onMonth).toHaveBeenLastCalledWith("2027-01");
    expect((screen.getByRole("button", { name: "Mês anterior" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));
    expect(onMonth).toHaveBeenLastCalledWith("2026-12");
  });

  it("mês sem nenhum dia com horário mostra o aviso", () => {
    render(<Harness initialMonth="2027-01" />);
    const notice = screen.getByRole("status");
    expect(notice.textContent).toBe("Sem horários neste mês. Tente o mês seguinte.");
    cleanup();
    render(<Harness locale="es" initialMonth="2027-01" />);
    expect(screen.getByRole("status").textContent).toBe("Sin horarios este mes. Prueba con el mes siguiente.");
    cleanup();
    render(<Harness locale="en" initialMonth="2027-01" />);
    expect(screen.getByRole("status").textContent).toBe("No times this month. Try the next month.");
  });

  it("mês com horários não mostra o aviso", () => {
    render(<Harness />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("enquanto carrega marca a grade como ocupada e não afirma que o mês está vazio", () => {
    render(<Harness initialMonth="2027-01" loading />);
    expect(screen.getByRole("grid").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("os dias de um mês só aparecem dentro das linhas da grade", () => {
    render(<Harness />);
    const rows = within(screen.getByRole("grid")).getAllByRole("row");
    // cabeçalho + semanas de dezembro/2026 (29/11 a 02/01 em grade de domingo: 5 semanas)
    expect(rows).toHaveLength(1 + 5);
  });
});
