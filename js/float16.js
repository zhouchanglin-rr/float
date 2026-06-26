/*
 * float16.js
 * --------------------------------------------------------------------------
 * 真实的 IEEE 754 半精度 (FP16) 与 bfloat16 (BF16) 编解码实现。
 *
 * FP16 (IEEE 754 binary16):  1 符号位 + 5 指数位 + 10 尾数位,  指数偏置 = 15
 *   - 最大正规数:  65504
 *   - 最小正规数:  2^-14  ≈ 6.10e-5
 *   - 最小次正规数: 2^-24  ≈ 5.96e-8
 *   - 有效精度:    10+1 = 11 bit  (约 3.3 位十进制)
 *
 * BF16 (bfloat16):           1 符号位 + 8 指数位 + 7 尾数位,  指数偏置 = 127
 *   - 与 FP32 完全相同的指数范围:  最大 ≈ 3.39e38, 最小正规数 ≈ 1.18e-38
 *   - 有效精度:    7+1 = 8 bit   (约 2.4 位十进制)
 *
 * 所有转换均采用 IEEE 754 默认的「就近舍入到偶数」(round to nearest, ties to even),
 * 并完整处理 次正规数 / 上溢到 Inf / 下溢到 0 / NaN。
 * --------------------------------------------------------------------------
 */

(function (global) {
  'use strict';

  // 复用的 4 字节缓冲, 用于在 float32 与其位模式之间互转
  const _buf = new ArrayBuffer(4);
  const _f32 = new Float32Array(_buf);
  const _u32 = new Uint32Array(_buf);

  function floatToF32Bits(value) {
    _f32[0] = value;
    return _u32[0] >>> 0;
  }

  function f32BitsToFloat(bits) {
    _u32[0] = bits >>> 0;
    return _f32[0];
  }

  /* ====================================================================
   *  FP16  (IEEE 754 binary16)
   * ==================================================================== */

  /**
   * 将一个 JS number (双精度) 转换为 FP16 的 16 位位模式 (0..0xFFFF)。
   * 采用就近舍入到偶数。
   */
  function toFloat16Bits(value) {
    const x = floatToF32Bits(value);

    const sign = (x >>> 16) & 0x8000;
    const exponent = (x >>> 23) & 0xff; // FP32 有偏指数
    const mantissa = x & 0x7fffff;      // FP32 23 位尾数

    // --- 特殊值: Inf / NaN ---
    if (exponent === 0xff) {
      if (mantissa !== 0) return sign | 0x7e00;        // NaN (保留静默位)
      return sign | 0x7c00;                            // ±Inf
    }

    // 去偏置后重新加上 FP16 的偏置 15
    let newExp = exponent - 127 + 15;

    if (newExp >= 0x1f) {
      // 指数过大 -> 上溢为 ±Inf
      return sign | 0x7c00;
    }

    if (newExp <= 0) {
      // 次正规数 或 下溢为 0
      if (newExp < -10) {
        // 太小, 直接归零 (含舍入也无法到达最小次正规数)
        return sign;
      }
      // 加上隐含的前导 1, 然后右移到次正规位置
      const fullMant = mantissa | 0x800000;        // 24 位 (含隐含 1)
      const shift = 14 - newExp;                   // 需要右移的位数 (14..24)
      let half = fullMant >>> shift;
      // 就近舍入到偶数
      const roundBit = (fullMant >>> (shift - 1)) & 1;
      const stickyMask = (1 << (shift - 1)) - 1;
      const sticky = (fullMant & stickyMask) !== 0 ? 1 : 0;
      if (roundBit && (sticky || (half & 1))) {
        half += 1; // 可能进位成最小正规数, 位模式自然正确
      }
      return sign | half;
    }

    // --- 正规数 ---
    let half = mantissa >>> 13;                    // 取高 10 位
    const roundBit = (mantissa >>> 12) & 1;
    const sticky = (mantissa & 0xfff) !== 0 ? 1 : 0;
    let result = (newExp << 10) | half;
    if (roundBit && (sticky || (half & 1))) {
      result += 1; // 进位可自然传播进指数, 甚至溢出为 Inf
    }
    return sign | result;
  }

  /** 将 FP16 的 16 位位模式解码回 JS number (双精度精确表示)。*/
  function float16BitsToFloat(h) {
    h = h & 0xffff;
    const sign = (h & 0x8000) ? -1 : 1;
    const exponent = (h >>> 10) & 0x1f;
    const mantissa = h & 0x3ff;

    if (exponent === 0) {
      // 零 或 次正规数
      return sign * mantissa * Math.pow(2, -24);
    }
    if (exponent === 0x1f) {
      return mantissa ? NaN : sign * Infinity;
    }
    return sign * (1 + mantissa / 1024) * Math.pow(2, exponent - 15);
  }

  /** 便捷函数: number -> 经过 FP16 量化后的 number。*/
  function roundToFloat16(value) {
    return float16BitsToFloat(toFloat16Bits(value));
  }

  /* ====================================================================
   *  BF16  (bfloat16)
   * ==================================================================== */

  /**
   * 将一个 JS number 转换为 BF16 的 16 位位模式。
   * BF16 即 FP32 的高 16 位, 这里对低 16 位做就近舍入到偶数。
   */
  function toBFloat16Bits(value) {
    const x = floatToF32Bits(value);

    const exponent = (x >>> 23) & 0xff;
    const mantissa = x & 0x7fffff;

    // NaN: 保持为 NaN (确保尾数非零)
    if (exponent === 0xff && mantissa !== 0) {
      return ((x >>> 16) | 0x0040) & 0xffff;
    }

    // 就近舍入到偶数: 加上 0x7FFF + 目标 LSB
    const lsb = (x >>> 16) & 1;
    const roundingBias = 0x7fff + lsb;
    const rounded = (x + roundingBias) >>> 0;
    return (rounded >>> 16) & 0xffff;
  }

  /** 将 BF16 的 16 位位模式解码回 JS number。*/
  function bfloat16BitsToFloat(b) {
    return f32BitsToFloat((b & 0xffff) << 16);
  }

  /** 便捷函数: number -> 经过 BF16 量化后的 number。*/
  function roundToBFloat16(value) {
    return bfloat16BitsToFloat(toBFloat16Bits(value));
  }

  /* ====================================================================
   *  辅助: 位拆解 (用于 UI 渲染)
   * ==================================================================== */

  /** 把整数 v 拆成长度为 width 的 '0'/'1' 字符数组。*/
  function bitsToArray(v, width) {
    const out = [];
    for (let i = width - 1; i >= 0; i--) {
      out.push(((v >>> i) & 1).toString());
    }
    return out;
  }

  /** 返回 FP16 位模式的结构化拆解。*/
  function decomposeFloat16(value) {
    const bits = toFloat16Bits(value);
    const sign = (bits >>> 15) & 1;
    const exp = (bits >>> 10) & 0x1f;
    const mant = bits & 0x3ff;
    return {
      format: 'fp16',
      bits,
      stored: float16BitsToFloat(bits),
      signBits: bitsToArray(sign, 1),
      exponentBits: bitsToArray(exp, 5),
      mantissaBits: bitsToArray(mant, 10),
      rawExponent: exp,
      bias: 15,
      isSubnormal: exp === 0 && mant !== 0,
      isInf: exp === 0x1f && mant === 0,
      isNaN: exp === 0x1f && mant !== 0,
      isZero: exp === 0 && mant === 0,
    };
  }

  /** 返回 BF16 位模式的结构化拆解。*/
  function decomposeBFloat16(value) {
    const bits = toBFloat16Bits(value);
    const sign = (bits >>> 15) & 1;
    const exp = (bits >>> 7) & 0xff;
    const mant = bits & 0x7f;
    return {
      format: 'bf16',
      bits,
      stored: bfloat16BitsToFloat(bits),
      signBits: bitsToArray(sign, 1),
      exponentBits: bitsToArray(exp, 8),
      mantissaBits: bitsToArray(mant, 7),
      rawExponent: exp,
      bias: 127,
      isSubnormal: exp === 0 && mant !== 0,
      isInf: exp === 0xff && mant === 0,
      isNaN: exp === 0xff && mant !== 0,
      isZero: exp === 0 && mant === 0,
    };
  }

  /**
   * 计算某个 number 在指定格式下的「ULP」(到下一个可表示数的间隔)。
   * 通过对位模式 +1 再解码得到下一个可表示值。
   */
  function ulpFloat16(value) {
    const stored = roundToFloat16(value);
    if (!isFinite(stored)) return Infinity;
    const bits = toFloat16Bits(value) & 0x7fff; // 取绝对值的位模式
    const next = float16BitsToFloat(bits + 1);
    return Math.abs(next - Math.abs(stored));
  }

  function ulpBFloat16(value) {
    const stored = roundToBFloat16(value);
    if (!isFinite(stored)) return Infinity;
    const bits = toBFloat16Bits(value) & 0x7fff;
    const next = bfloat16BitsToFloat(bits + 1);
    return Math.abs(next - Math.abs(stored));
  }

  // 关键常量
  const CONST = {
    FP16_MAX: 65504,
    FP16_MIN_NORMAL: Math.pow(2, -14),     // ≈ 6.10e-5
    FP16_MIN_SUBNORMAL: Math.pow(2, -24),  // ≈ 5.96e-8
    BF16_MAX: bfloat16BitsToFloat(0x7f7f), // ≈ 3.39e38
    BF16_MIN_NORMAL: Math.pow(2, -126),    // ≈ 1.18e-38
    BF16_MIN_SUBNORMAL: Math.pow(2, -133), // ≈ 9.18e-41
  };

  global.Float16 = {
    toFloat16Bits,
    float16BitsToFloat,
    roundToFloat16,
    toBFloat16Bits,
    bfloat16BitsToFloat,
    roundToBFloat16,
    decomposeFloat16,
    decomposeBFloat16,
    ulpFloat16,
    ulpBFloat16,
    bitsToArray,
    CONST,
  };
})(typeof window !== 'undefined' ? window : globalThis);
