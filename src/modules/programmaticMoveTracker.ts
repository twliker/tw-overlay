interface Point {
  x: number;
  y: number;
}

interface ProgrammaticMove extends Point {
  fromX: number;
  fromY: number;
  ignoreMismatchUntil: number;
}

/** 네이티브 setPosition/setBounds가 발생시키는 중간 move 이벤트를 사용자 드래그와 구분합니다. */
export class ProgrammaticMoveTracker {
  private readonly moves: Record<string, ProgrammaticMove> = {};

  constructor(
    private readonly positionThreshold: number,
    private readonly intermediateMoveWindowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  record(key: string, target: Point, current: Point): void {
    this.moves[key] = {
      x: target.x,
      y: target.y,
      fromX: current.x,
      fromY: current.y,
      ignoreMismatchUntil: this.now() + this.intermediateMoveWindowMs,
    };
  }

  consume(key: string, current?: Point): boolean {
    const pending = this.moves[key];
    if (!pending) return false;

    if (current) {
      const reachedTarget = Math.abs(current.x - pending.x) <= this.positionThreshold
        && Math.abs(current.y - pending.y) <= this.positionThreshold;
      if (reachedTarget) {
        delete this.moves[key];
        return true;
      }

      const isWithinMovePath = (value: number, from: number, to: number) =>
        value >= Math.min(from, to) - this.positionThreshold
        && value <= Math.max(from, to) + this.positionThreshold;
      const isNativeIntermediateMove = isWithinMovePath(current.x, pending.fromX, pending.x)
        && isWithinMovePath(current.y, pending.fromY, pending.y);
      if (this.now() <= pending.ignoreMismatchUntil && isNativeIntermediateMove) return true;
    }

    delete this.moves[key];
    return false;
  }

  clear(): void {
    for (const key of Object.keys(this.moves)) delete this.moves[key];
  }
}
