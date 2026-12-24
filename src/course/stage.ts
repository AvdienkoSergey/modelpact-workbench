/**
 * Путь по уроку: на каждом шаге чтение, объяснение с вопросом и практика, после шагов проверка
 * (/test) и лабораторная. К предмету не привязан.
 *
 * Зачем: ведёт урок наставник в разговоре, но порядок остаётся за кодом: наставник может только
 * попросить следующий этап, а какой он, решается здесь.
 */

export interface StepStage {
  readonly kind: "read" | "explain" | "practice";
  /** Номер шага, с 1. */
  readonly step: number;
}

export type Stage =
  StepStage | { readonly kind: "test" } | { readonly kind: "lab" };

export const FIRST_STAGE: Stage = { kind: "read", step: 1 };

export const isStepStage = (stage: Stage): stage is StepStage =>
  "step" in stage;

/** Следующий этап. Из проверки и лабораторной выходят не разговором, а сдав их: null. */
export function findNextStage(stage: Stage, stepCount: number): Stage | null {
  switch (stage.kind) {
    case "read":
      return { kind: "explain", step: stage.step };
    case "explain":
      return { kind: "practice", step: stage.step };
    case "practice":
      return stage.step < stepCount
        ? { kind: "read", step: stage.step + 1 }
        : { kind: "test" };
    case "test":
    case "lab":
      return null;
  }
}
