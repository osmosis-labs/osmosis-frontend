import { bigIntAbs as abs, bigIntPow as pow } from "./bigint-utils";
import { CoinUtils } from "./coin-utils";
import {
  exponentDecStringToDecString,
  isExponentDecString,
  isValidDecimalString,
} from "./etc";
import { Int } from "./int";

export class Dec {
  public static readonly precision = 18;
  // Bytes required to represent the above precision is 18.
  // Ceiling[Log2[999 999 999 999 999 999]]
  protected static readonly decimalPrecisionBits = 60;
  // Max bit length for `Dec` is 256 + 60(decimalPrecisionBits)
  // The int in the `Dec` is handled as integer assuming that it has 18 precision.
  // (2 ** (256 + 60) - 1)
  protected static readonly maxDec = BigInt(
    "133499189745056880149688856635597007162669032647290798121690100488888732861290034376435130433535"
  );

  protected static readonly precisionMultipliers: readonly bigint[] =
    Array.from({ length: Dec.precision + 1 }, (_, i) =>
      pow(BigInt(10), BigInt(Dec.precision - i))
    );

  protected static calcPrecisionMultiplier(prec: number): bigint {
    if (prec < 0) {
      throw new Error("Invalid prec");
    }
    if (prec > Dec.precision) {
      throw new Error("Too much precision");
    }
    if (!Number.isInteger(prec)) throw new RangeError("Invalid prec");
    return Dec.precisionMultipliers[prec];
  }

  protected static reduceDecimalsFromString(str: string): {
    res: string;
    isDownToZero: boolean;
  } {
    const decimalPointIndex = str.indexOf(".");
    if (decimalPointIndex < 0) {
      return {
        res: str,
        isDownToZero: false,
      };
    }

    const exceededDecimals = str.length - 1 - decimalPointIndex - Dec.precision;
    if (exceededDecimals <= 0) {
      return {
        res: str,
        isDownToZero: false,
      };
    }

    const res = str.slice(0, str.length - exceededDecimals);
    return {
      res,
      isDownToZero: /^[0.]*$/.test(res),
    };
  }

  protected int: bigint;

  /**
   * Create a new Dec from integer with decimal place at prec
   * @param int - Parse a number | bigint | string into a Dec.
   * If int is string and contains dot(.), prec is ignored and automatically calculated.
   * @param prec - Precision
   */
  constructor(int: number | string | bigint | Int, prec: number = 0) {
    if (typeof int === "number") {
      int = int.toString();
    }

    if (typeof int === "string") {
      if (int.length === 0) {
        throw new Error("empty string");
      }
      if (!isValidDecimalString(int)) {
        if (isExponentDecString(int)) {
          int = exponentDecStringToDecString(int);
        } else {
          throw new Error(`invalid decimal: ${int}`);
        }
      }
      // Even if an input with more than 18 decimals, it does not throw an error and ignores the rest.
      const reduced = Dec.reduceDecimalsFromString(int);
      if (reduced.isDownToZero) {
        // However, as a result, if the input becomes 0, a problem may occur in mul or quo. In this case, print a warning.
        console.log(
          `WARNING: Got ${int}. Dec can only handle up to 18 decimals. However, since the decimal point of the input exceeds 18 digits, the remainder is discarded. As a result, input becomes 0.`
        );
      }
      int = reduced.res;
      if (int.indexOf(".") >= 0) {
        prec = int.length - int.indexOf(".") - 1;
        int = int.replace(".", "");
      }
      this.int = BigInt(int);
    } else if (int instanceof Int) {
      this.int = int.toBigNumber();
    } else {
      this.int = BigInt(int);
    }

    this.int = this.int * Dec.calcPrecisionMultiplier(prec);

    this.checkBitLen();
  }

  protected checkBitLen(): void {
    Dec.checked(this.int);
  }

  // The intermediate product or quotient must fit before discarding digits.
  private static checked(value: bigint): bigint {
    if (abs(value) > Dec.maxDec) {
      throw new Error(`Integer out of range ${value}`);
    }
    return value;
  }

  public isZero(): boolean {
    return this.int === BigInt(0);
  }

  public isNegative(): boolean {
    return this.int < BigInt(0);
  }

  public isPositive(): boolean {
    return this.int > BigInt(0);
  }

  public equals(d2: Dec): boolean {
    return this.int === d2.int;
  }

  /**
   * Alias for the greater method.
   */
  public gt(d2: Dec): boolean {
    return this.int > d2.int;
  }

  /**
   * Alias for the greaterOrEquals method.
   */
  public gte(d2: Dec): boolean {
    return this.int >= d2.int;
  }

  /**
   * Alias for the lesser method.
   */
  public lt(d2: Dec): boolean {
    return this.int < d2.int;
  }

  /**
   * Alias for the lesserOrEquals method.
   */
  public lte(d2: Dec): boolean {
    return this.int <= d2.int;
  }

  /**
   * reverse the decimal sign.
   */
  public neg(): Dec {
    return new Dec(-this.int, Dec.precision);
  }

  /**
   * Returns the absolute value of a decimals.
   */
  public abs(): Dec {
    return new Dec(abs(this.int), Dec.precision);
  }

  public add(d2: Dec): Dec {
    return new Dec(this.int + d2.int, Dec.precision);
  }

  public sub(d2: Dec): Dec {
    return new Dec(this.int - d2.int, Dec.precision);
  }

  public pow(n: Int): Dec {
    if (n.isZero()) {
      return new Dec(1);
    }

    if (n.isNegative()) {
      return new Dec(1).quo(this.pow(n.abs()));
    }

    let base = new Dec(this.int, Dec.precision);
    let tmp = new Dec(1);

    for (let i = n.toBigNumber(); i > BigInt(1); i /= BigInt(2)) {
      if (i % BigInt(2) !== BigInt(0)) {
        tmp = tmp.mul(base);
      }
      base = base.mul(base);
    }

    return base.mul(tmp);
  }

  public mul(d2: Dec): Dec {
    return new Dec(
      Dec.roundScaled(Dec.checked(this.int * d2.int)),
      Dec.precision
    );
  }

  public mulTruncate(d2: Dec): Dec {
    return new Dec(
      Dec.truncateScaled(Dec.checked(this.int * d2.int)),
      Dec.precision
    );
  }

  protected mulRaw(d2: Dec): Dec {
    return new Dec(this.int * d2.int, Dec.precision);
  }

  public quo(d2: Dec): Dec {
    return new Dec(Dec.roundScaled(this.quotient(d2)), Dec.precision);
  }

  public quoTruncate(d2: Dec): Dec {
    return new Dec(Dec.truncateScaled(this.quotient(d2)), Dec.precision);
  }

  public quoRoundUp(d2: Dec): Dec {
    return new Dec(Dec.roundUpScaled(this.quotient(d2)), Dec.precision);
  }

  protected quoRaw(d2: Dec): Dec {
    return new Dec(this.quotient(d2), Dec.precision);
  }

  private quotient(d2: Dec): bigint {
    const precision = Dec.calcPrecisionMultiplier(0);

    // multiply precision twice
    const mul = this.int * precision * precision;
    return Dec.checked(mul / d2.int);
  }

  public isInteger(): boolean {
    const precision = Dec.calcPrecisionMultiplier(0);
    return this.int % precision === BigInt(0);
  }

  /**
   * Remove a Precision amount of rightmost digits and perform bankers rounding
   * on the remainder (gaussian rounding) on the digits which have been removed.
   */
  protected chopPrecisionAndRound(): bigint {
    return Dec.roundScaled(this.int);
  }

  private static roundScaled(value: bigint): bigint {
    const scale = Dec.calcPrecisionMultiplier(0);
    const quotient = value / scale;
    const remainder = abs(value % scale);
    const half = scale / BigInt(2);
    if (
      remainder < half ||
      (remainder === half && quotient % BigInt(2) === BigInt(0))
    ) {
      return quotient;
    }
    return value < BigInt(0) ? quotient - BigInt(1) : quotient + BigInt(1);
  }

  protected chopPrecisionAndRoundUp(): bigint {
    return Dec.roundUpScaled(this.int);
  }

  private static roundUpScaled(value: bigint): bigint {
    const scale = Dec.calcPrecisionMultiplier(0);
    const quotient = value / scale;
    return value % scale > BigInt(0) ? quotient + BigInt(1) : quotient;
  }

  protected chopPrecisionAndTruncate(): bigint {
    return Dec.truncateScaled(this.int);
  }

  private static truncateScaled(value: bigint): bigint {
    return value / Dec.calcPrecisionMultiplier(0);
  }

  public toString(
    prec: number = Dec.precision,
    locale: boolean = false
  ): string {
    const precision = Dec.calcPrecisionMultiplier(0);
    const int = abs(this.int);
    const integer = int / precision;
    const fraction = int % precision;

    const fractionStr = fraction
      .toString()
      .padStart(Dec.precision, "0")
      .substring(0, prec);

    const isNegative =
      this.isNegative() && !(integer === BigInt(0) && fractionStr.length === 0);

    const integerStr = locale
      ? // @ts-ignore
        CoinUtils.integerStringToUSLocaleString(integer.toString())
      : integer.toString();

    return `${isNegative ? "-" : ""}${integerStr}${
      fractionStr.length > 0 ? "." + fractionStr : ""
    }`;
  }

  /**
   * Serialize as a decimal string. Native `bigint` fields make
   * `JSON.stringify` throw otherwise.
   */
  public toJSON(): string {
    return this.toString();
  }

  public round(): Int {
    return new Int(this.chopPrecisionAndRound());
  }

  public roundUp(): Int {
    return new Int(this.chopPrecisionAndRoundUp());
  }

  public truncate(): Int {
    return new Int(this.chopPrecisionAndTruncate());
  }

  public roundDec(): Dec {
    return new Dec(this.chopPrecisionAndRound(), 0);
  }

  public roundUpDec(): Dec {
    return new Dec(this.chopPrecisionAndRoundUp(), 0);
  }

  public truncateDec(): Dec {
    return new Dec(this.chopPrecisionAndTruncate(), 0);
  }
}
