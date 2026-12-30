/** Кадр длиннее этого считается медленным: чуть больше 51 кадра в секунду. */
const SLOW = 19.4;
/** Короче этого есть запас. На обычном экране в 60 Гц быстрее 16,7 мс не бывает. */
const QUICK = 17.5;
/** Как часто принимается решение, мс. */
const TICK = 700;

/** Следит за частотой кадров и говорит, насколько облегчить картину, чтобы она оставалась плавной. */
export class Pace {
  /** 0: всё рисуется с полной подробностью, 1: дальше упрощать уже нельзя, станет заметно. */
  strain = 0;
  /** Средний промежуток между кадрами в миллисекундах. */
  interval = 16;
  private spent = 0;
  /** Сколько решений подряд запас держится; меньше нуля сразу после того, как подробность вернули. */
  private calm = 0;
  private patience = 4;

  /** gap: миллисекунды с прошлого кадра. */
  tick(gap: number): void {
    // Свёрнутая вкладка и разовые паузы на пересборку леса о видеокарте ничего не говорят.
    if (gap > 250) return;
    this.interval += (gap - this.interval) * 0.05;
    this.spent += gap;
    if (this.spent < TICK) return;
    this.spent = 0;
    if (this.interval > SLOW && this.strain < 1) {
      // Только что вернули подробность, и кадры снова просели: в следующий раз ждём дольше.
      if (this.calm < 0) this.patience = Math.min(60, this.patience * 2);
      this.strain = Math.min(1, this.strain + (this.interval > 28 ? 0.5 : 0.25));
      this.calm = 0;
    } else if (this.interval < QUICK && this.strain > 0) {
      if (++this.calm < this.patience) return;
      this.strain = Math.max(0, this.strain - 0.25);
      this.calm = -3;
    } else if (this.calm < 0) this.calm++;
  }
}
