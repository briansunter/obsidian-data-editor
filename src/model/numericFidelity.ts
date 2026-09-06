/**
 * One loss-aware numeric policy shared by JSON scanning, scalar conversion,
 * and numeric cell input.
 *
 * Policy (emitted-literal stability): a decimal number literal is safe for
 * tree editing iff the exact decimal value it denotes equals the exact
 * decimal value of the literal that serialization would emit
 * (`String(Number(token))`). Editing a field then never rewrites the
 * represented value of an untouched field:
 *
 * - `"0.1"` → emits `"0.1"` — identical, safe.
 * - `"1e3"` → emits `"1000"` — same decimal value, safe formatting change.
 * - `"9007199254740993"` → emits `"9007199254740992"` — value changes, unsafe.
 * - `"3e-324"` → emits `"5e-324"` — value changes (nonzero subnormal
 *   rounding), unsafe.
 * - `"1e-400"` → emits `"0"` — value changes (underflow), unsafe.
 *
 * Comparing exact decimal values (coefficient/exponent normalization) rather
 * than binary64 values matters: comparing both sides after `Number()`
 * conversion would hide exactly the losses being detected.
 */

const DECIMAL_TOKEN = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

/** Overlong literals are rejected before BigInt work (pathological-input guard). */
const MAX_TOKEN_CHARS = 2000;

export interface DecimalParts {
	sign: 1 | -1;
	/** Coefficient with leading zeros removed (but never empty). */
	coeff: bigint;
	/** Power of ten: value = sign * coeff * 10^exp. */
	exp: number;
}

export function parseDecimalToken(token: string): DecimalParts | null {
	if (token.length === 0 || token.length > MAX_TOKEN_CHARS) return null;
	const m = DECIMAL_TOKEN.exec(token);
	if (!m) return null;
	const intPart = m[2] ?? "";
	const fracPart = m[3] ?? "";
	const expPart = Number(m[4] ?? "0");
	if (!Number.isSafeInteger(expPart)) return null;
	const digits = `${intPart}${fracPart}`.replace(/^0+/, "") || "0";
	let coeff: bigint;
	try {
		coeff = BigInt(digits);
	} catch {
		return null;
	}
	return { sign: m[1] === "-" ? -1 : 1, coeff, exp: expPart - fracPart.length };
}

/** Canonicalize (strip trailing zeros) so equal values compare structurally. */
function canonical(parts: DecimalParts): { sign: 1 | -1; coeff: bigint; exp: number } {
	const zero = BigInt(0);
	const ten = BigInt(10);
	if (parts.coeff === zero) return { sign: 1, coeff: zero, exp: 0 };
	let { coeff, exp } = parts;
	while (coeff % ten === zero) {
		coeff /= ten;
		exp += 1;
	}
	return { sign: parts.sign, coeff, exp };
}

export function decimalEquals(a: DecimalParts, b: DecimalParts): boolean {
	const x = canonical(a);
	const y = canonical(b);
	return x.sign === y.sign && x.coeff === y.coeff && x.exp === y.exp;
}

/**
 * True when `token` round-trips through binary64 without changing the
 * denoted decimal value. Non-finite results are never stable.
 */
export function isStableNumberToken(token: string): boolean {
	const original = parseDecimalToken(token);
	if (!original) return false;
	const n = Number(token);
	if (!Number.isFinite(n)) return false;
	const emitted = parseDecimalToken(String(n));
	if (!emitted) return false;
	return decimalEquals(original, emitted);
}

/**
 * Parse user- or conversion-supplied numeric text, refusing values that
 * would lose precision before any downstream scanner could help.
 * Throws with a human-readable reason when the input is not usable.
 */
export function parseLosslessNumber(raw: string): number {
	const trimmed = raw.trim();
	if (trimmed.length === 0) throw new Error("Enter a number");
	const n = Number(trimmed);
	if (!Number.isFinite(n)) throw new Error(`"${trimmed}" is not a finite number`);
	if (!isStableNumberToken(trimmed)) {
		throw new Error(`"${trimmed}" cannot be represented exactly and would change value`);
	}
	return n;
}
