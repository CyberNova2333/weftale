// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Weftale · 织叙 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
//! HCA 解码（设计文稿附录 D Q56／Q57／Q66）：CRI HCA v1.3–v3.0，`ciph` 类型 0／1／56，整段解码为 f32 PCM。
//!
//! 出处与许可（Q66）：
//! - 常量表（量化位数、读码位数与读码值、缩放、窗函数、强度立体声比例、高频重建换算、ATH 基准曲线）与解码流程
//!   参照 FFmpeg libavcodec 的 `hcadec.c`／`hca_data.h`（GNU LGPL 2.1 或更高版本）；
//! - 类型 1 密码表与循环点、编码器前后静音的换算参照 vgmstream 的 `clhca.c`（ISC 许可）。
//!
//! 以上两份实现只作对照，本文件为本仓自写的 Rust 代码，随本仓以 AGPLv3 发布。
//! 不读文件、不起线程（S1）：调用方把整份 HCA 字节与可选的 64 位密钥交进来。

/// 解码结果：各声道样本已去掉编码器前置静音与末尾填充；循环点为样本位置，终点不含。
#[derive(Debug)]
pub struct Pcm {
    pub sample_rate: u32,
    pub channels: Vec<Vec<f32>>,
    pub loop_points: Option<(u32, u32)>,
}

const MASK: u32 = 0x7F7F_7F7F;
const SAMPLES_PER_BLOCK: usize = 1024;
const MAX_CHANNELS: usize = 16;

const fn tag(s: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*s)
}
const T_HCA: u32 = tag(b"HCA\0");
const T_FMT: u32 = tag(b"fmt\0");
const T_COMP: u32 = tag(b"comp");
const T_DEC: u32 = tag(b"dec\0");
const T_VBR: u32 = tag(b"vbr\0");
const T_ATH: u32 = tag(b"ath\0");
const T_LOOP: u32 = tag(b"loop");
const T_CIPH: u32 = tag(b"ciph");
const T_RVA: u32 = tag(b"rva\0");
const T_COMM: u32 = tag(b"comm");
const T_PAD: u32 = tag(b"pad\0");

// —— 常量表（转录自 FFmpeg hca_data.h，LGPL-2.1+） ——

const MAX_BITS_TABLE: [u8; 16] = [0, 2, 3, 3, 4, 4, 4, 4, 5, 6, 7, 8, 9, 10, 11, 12];

const QUANT_SPECTRUM_BITS: [u8; 128] = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, //
    1, 1, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, //
    2, 2, 2, 2, 2, 2, 3, 3, 0, 0, 0, 0, 0, 0, 0, 0, //
    2, 2, 3, 3, 3, 3, 3, 3, 0, 0, 0, 0, 0, 0, 0, 0, //
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4, 4, //
    3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, //
    3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, //
    3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, //
];

const QUANT_SPECTRUM_VALUE: [i8; 128] = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, //
    0, 0, 1, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, //
    0, 0, 1, 1, -1, -1, 2, -2, 0, 0, 0, 0, 0, 0, 0, 0, //
    0, 0, 1, -1, 2, -2, 3, -3, 0, 0, 0, 0, 0, 0, 0, 0, //
    0, 0, 1, 1, -1, -1, 2, 2, -2, -2, 3, 3, -3, -3, 4, -4, //
    0, 0, 1, 1, -1, -1, 2, 2, -2, -2, 3, -3, 4, -4, 5, -5, //
    0, 0, 1, 1, -1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, //
    0, 0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, //
];

const SCALE_TABLE: [u8; 59] = [
    15, 14, 14, 14, 14, 14, 14, 13, 13, //
    13, 13, 13, 13, 12, 12, 12, 12, //
    12, 12, 11, 11, 11, 11, 11, 11, //
    10, 10, 10, 10, 10, 10, 10, 9, //
    9, 9, 9, 9, 9, 8, 8, 8, //
    8, 8, 8, 7, 6, 6, 5, 4, //
    4, 4, 3, 3, 3, 2, 2, 2, //
    2, 1,
];

const WINDOW: [f32; 128] = [
    0.000690534, 0.00197623, 0.00367386, 0.00572424, 0.0080967, 0.0107732, 0.0137425, 0.0169979, //
    0.0205353, 0.0243529, 0.0284505, 0.0328291, 0.0374906, 0.0424379, 0.0476744, 0.0532043, //
    0.0590321, 0.0651629, 0.071602, 0.0783552, 0.0854285, 0.092828, 0.10056, 0.108631, //
    0.117048, 0.125817, 0.134944, 0.144437, 0.1543, 0.164539, 0.175161, 0.186169, //
    0.197569, 0.209363, 0.221555, 0.234145, 0.247136, 0.260526, 0.274313, 0.288493, //
    0.303062, 0.318012, 0.333333, 0.349015, 0.365044, 0.381403, 0.398073, 0.415034, //
    0.43226, 0.449725, 0.4674, 0.485251, 0.503245, 0.521344, 0.539509, 0.557698, //
    0.575869, 0.593978, 0.611981, 0.629831, 0.647486, 0.6649, 0.682031, 0.698838, //
    0.71528, 0.731323, 0.746932, 0.762077, 0.776732, 0.790873, 0.804481, 0.817542, //
    0.830044, 0.84198, 0.853347, 0.864144, 0.874375, 0.884046, 0.893167, 0.901749, //
    0.909806, 0.917354, 0.924409, 0.93099, 0.937117, 0.942809, 0.948087, 0.952971, //
    0.957482, 0.961641, 0.965467, 0.968981, 0.972202, 0.975148, 0.977838, 0.980289, //
    0.982518, 0.98454, 0.986371, 0.988024, 0.989514, 0.990853, 0.992053, 0.993126, //
    0.994082, 0.994931, 0.995682, 0.996344, 0.996926, 0.997433, 0.997875, 0.998256, //
    0.998584, 0.998863, 0.999099, 0.999297, 0.999461, 0.999595, 0.999703, 0.999789, //
    0.999856, 0.999906, 0.999942, 0.999967, 0.999984, 0.999993, 0.999998, 1.0, //
];

const INTENSITY_RATIO_TABLE: [f32; 16] = [
    2.0, 1.85714, 1.71429, 1.57143, 1.42857, 1.28571, 1.14286, 1.0, //
    0.857143, 0.714286, 0.571429, 0.428571, 0.285714, 0.142857, 0.0, 0.0, //
];

const SCALE_CONVERSION_TABLE: [f32; 128] = [
    0.0, 0.0, 1.87066e-08, 2.49253e-08, 3.32113e-08, 4.42518e-08, 5.89626e-08, 7.85637e-08, 1.04681e-07, //
    1.3948e-07, 1.85848e-07, 2.4763e-07, 3.2995e-07, 4.39636e-07, 5.85785e-07, 7.80519e-07, 1.03999e-06, //
    1.38572e-06, 1.84637e-06, 2.46017e-06, 3.27801e-06, 4.36772e-06, 5.8197e-06, 7.75435e-06, 1.03321e-05, //
    1.37669e-05, 1.83435e-05, 2.44414e-05, 3.25665e-05, 4.33927e-05, 5.78179e-05, 7.70384e-05, 0.000102648, //
    0.000136772, 0.00018224, 0.000242822, 0.000323544, 0.000431101, 0.000574413, 0.000765366, 0.0010198, //
    0.00135881, 0.00181053, 0.0024124, 0.00321437, 0.00428293, 0.00570671, 0.00760381, 0.0101316, //
    0.0134996, 0.0179873, 0.0239669, 0.0319343, 0.0425503, 0.0566954, 0.0755428, 0.100656, //
    0.134117, 0.178702, 0.238108, 0.317263, 0.422731, 0.563261, 0.750507, //
    1.0, 1.33243, 1.77538, 2.36557, 3.15196, 4.19978, 5.59592, 7.45618, //
    9.93486, 13.2375, 17.6381, 23.5016, 31.3143, 41.7242, 55.5947, 74.0762, //
    98.7015, 131.513, 175.232, 233.485, 311.103, 414.524, 552.326, 735.937, //
    980.586, 1306.56, 1740.91, 2319.64, 3090.77, 4118.24, 5487.28, 7311.43, //
    9741.98, 12980.5, 17295.7, 23045.3, 30706.4, 40914.2, 54515.4, 72638.0, //
    96785.3, 128960.0, 171830.0, 228952.0, 305064.0, 406477.0, 541603.0, 721649.0, //
    961548.0, 1.2812e+06, 1.70711e+06, 2.27461e+06, 3.03076e+06, 4.03829e+06, 5.38075e+06, 7.16948e+06, //
    9.55285e+06, 1.27285e+07, 1.69599e+07, 2.25979e+07, 3.01102e+07, 4.01198e+07, 5.3457e+07, 0.0, //
];

const SCALE_CONV_BIAS: i32 = 64;

const DEQUANTIZER_SCALING_TABLE: [f32; 64] = [
    1.58838e-07, 2.11641e-07, 2.81998e-07, 3.75743e-07, 5.00652e-07, 6.67085e-07, 8.88846e-07, 1.18433e-06, //
    1.57804e-06, 2.10263e-06, 2.80161e-06, 3.73296e-06, 4.97391e-06, 6.6274e-06, 8.83057e-06, 1.17661e-05, //
    1.56776e-05, 2.08893e-05, 2.78336e-05, 3.70864e-05, 4.94151e-05, 6.58423e-05, 8.77305e-05, 0.000116895, //
    0.000155755, 0.000207533, 0.000276523, 0.000368448, 0.000490933, 0.000654135, 0.00087159, 0.00116134, //
    0.0015474, 0.00206181, 0.00274722, 0.00366048, 0.00487735, 0.00649874, 0.00865913, 0.0115377, //
    0.0153732, 0.0204838, 0.0272932, 0.0363664, 0.0484558, 0.0645641, 0.0860272, 0.114626, //
    0.152731, 0.203503, 0.271155, 0.361295, 0.481401, 0.641435, 0.854669, 1.13879, //
    1.51736, 2.02178, 2.69388, 3.58942, 4.78266, 6.37257, 8.49102, 11.3137, //
];

const QUANT_STEP_SIZE: [f32; 16] = [
    0.0, 0.666667, 0.4, 0.285714, 0.222222, 0.181818, 0.153846, 0.133333, 0.0645161, //
    0.031746, 0.015748, 0.00784314, 0.00391389, 0.00195503, 0.00097704, 0.000488401, //
];

const ATH_BASE_CURVE: [u8; 656] = [
    0x78, 0x5F, 0x56, 0x51, 0x4E, 0x4C, 0x4B, 0x49, 0x48, 0x48, 0x47, 0x46, 0x46, 0x45, 0x45, 0x45, //
    0x44, 0x44, 0x44, 0x44, 0x43, 0x43, 0x43, 0x43, 0x43, 0x43, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, //
    0x42, 0x42, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x40, 0x40, 0x40, 0x40, //
    0x40, 0x40, 0x40, 0x40, 0x40, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, //
    0x3F, 0x3F, 0x3F, 0x3E, 0x3E, 0x3E, 0x3E, 0x3E, 0x3E, 0x3D, 0x3D, 0x3D, 0x3D, 0x3D, 0x3D, 0x3D, //
    0x3C, 0x3C, 0x3C, 0x3C, 0x3C, 0x3C, 0x3C, 0x3C, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, //
    0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, //
    0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3B, 0x3C, 0x3C, 0x3C, 0x3C, 0x3C, 0x3C, 0x3C, 0x3C, //
    0x3D, 0x3D, 0x3D, 0x3D, 0x3D, 0x3D, 0x3D, 0x3D, 0x3E, 0x3E, 0x3E, 0x3E, 0x3E, 0x3E, 0x3E, 0x3F, //
    0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, 0x3F, //
    0x3F, 0x3F, 0x3F, 0x3F, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, //
    0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x40, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, //
    0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, //
    0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, //
    0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x42, 0x43, 0x43, 0x43, //
    0x43, 0x43, 0x43, 0x43, 0x43, 0x43, 0x43, 0x43, 0x43, 0x43, 0x43, 0x43, 0x43, 0x43, 0x44, 0x44, //
    0x44, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44, 0x44, 0x45, 0x45, 0x45, 0x45, //
    0x45, 0x45, 0x45, 0x45, 0x45, 0x45, 0x45, 0x45, 0x46, 0x46, 0x46, 0x46, 0x46, 0x46, 0x46, 0x46, //
    0x46, 0x46, 0x47, 0x47, 0x47, 0x47, 0x47, 0x47, 0x47, 0x47, 0x47, 0x47, 0x48, 0x48, 0x48, 0x48, //
    0x48, 0x48, 0x48, 0x48, 0x49, 0x49, 0x49, 0x49, 0x49, 0x49, 0x49, 0x49, 0x4A, 0x4A, 0x4A, 0x4A, //
    0x4A, 0x4A, 0x4A, 0x4A, 0x4B, 0x4B, 0x4B, 0x4B, 0x4B, 0x4B, 0x4B, 0x4C, 0x4C, 0x4C, 0x4C, 0x4C, //
    0x4C, 0x4D, 0x4D, 0x4D, 0x4D, 0x4D, 0x4D, 0x4E, 0x4E, 0x4E, 0x4E, 0x4E, 0x4E, 0x4F, 0x4F, 0x4F, //
    0x4F, 0x4F, 0x4F, 0x50, 0x50, 0x50, 0x50, 0x50, 0x51, 0x51, 0x51, 0x51, 0x51, 0x52, 0x52, 0x52, //
    0x52, 0x52, 0x53, 0x53, 0x53, 0x53, 0x54, 0x54, 0x54, 0x54, 0x54, 0x55, 0x55, 0x55, 0x55, 0x56, //
    0x56, 0x56, 0x56, 0x57, 0x57, 0x57, 0x57, 0x57, 0x58, 0x58, 0x58, 0x59, 0x59, 0x59, 0x59, 0x5A, //
    0x5A, 0x5A, 0x5A, 0x5B, 0x5B, 0x5B, 0x5B, 0x5C, 0x5C, 0x5C, 0x5D, 0x5D, 0x5D, 0x5D, 0x5E, 0x5E, //
    0x5E, 0x5F, 0x5F, 0x5F, 0x60, 0x60, 0x60, 0x61, 0x61, 0x61, 0x61, 0x62, 0x62, 0x62, 0x63, 0x63, //
    0x63, 0x64, 0x64, 0x64, 0x65, 0x65, 0x66, 0x66, 0x66, 0x67, 0x67, 0x67, 0x68, 0x68, 0x68, 0x69, //
    0x69, 0x6A, 0x6A, 0x6A, 0x6B, 0x6B, 0x6B, 0x6C, 0x6C, 0x6D, 0x6D, 0x6D, 0x6E, 0x6E, 0x6F, 0x6F, //
    0x70, 0x70, 0x70, 0x71, 0x71, 0x72, 0x72, 0x73, 0x73, 0x73, 0x74, 0x74, 0x75, 0x75, 0x76, 0x76, //
    0x77, 0x77, 0x78, 0x78, 0x78, 0x79, 0x79, 0x7A, 0x7A, 0x7B, 0x7B, 0x7C, 0x7C, 0x7D, 0x7D, 0x7E, //
    0x7E, 0x7F, 0x7F, 0x80, 0x80, 0x81, 0x81, 0x82, 0x83, 0x83, 0x84, 0x84, 0x85, 0x85, 0x86, 0x86, //
    0x87, 0x88, 0x88, 0x89, 0x89, 0x8A, 0x8A, 0x8B, 0x8C, 0x8C, 0x8D, 0x8D, 0x8E, 0x8F, 0x8F, 0x90, //
    0x90, 0x91, 0x92, 0x92, 0x93, 0x94, 0x94, 0x95, 0x95, 0x96, 0x97, 0x97, 0x98, 0x99, 0x99, 0x9A, //
    0x9B, 0x9B, 0x9C, 0x9D, 0x9D, 0x9E, 0x9F, 0xA0, 0xA0, 0xA1, 0xA2, 0xA2, 0xA3, 0xA4, 0xA5, 0xA5, //
    0xA6, 0xA7, 0xA7, 0xA8, 0xA9, 0xAA, 0xAA, 0xAB, 0xAC, 0xAD, 0xAE, 0xAE, 0xAF, 0xB0, 0xB1, 0xB1, //
    0xB2, 0xB3, 0xB4, 0xB5, 0xB6, 0xB6, 0xB7, 0xB8, 0xB9, 0xBA, 0xBA, 0xBB, 0xBC, 0xBD, 0xBE, 0xBF, //
    0xC0, 0xC1, 0xC1, 0xC2, 0xC3, 0xC4, 0xC5, 0xC6, 0xC7, 0xC8, 0xC9, 0xC9, 0xCA, 0xCB, 0xCC, 0xCD, //
    0xCE, 0xCF, 0xD0, 0xD1, 0xD2, 0xD3, 0xD4, 0xD5, 0xD6, 0xD7, 0xD8, 0xD9, 0xDA, 0xDB, 0xDC, 0xDD, //
    0xDE, 0xDF, 0xE0, 0xE1, 0xE2, 0xE3, 0xE4, 0xE5, 0xE6, 0xE7, 0xE8, 0xE9, 0xEA, 0xEB, 0xED, 0xEE, //
    0xEF, 0xF0, 0xF1, 0xF2, 0xF3, 0xF4, 0xF5, 0xF7, 0xF8, 0xF9, 0xFA, 0xFB, 0xFC, 0xFD, 0xFF, 0xFF, //
];

// —— CRC-16（多项式 0x8005，初值 0，高位在前；整块连同末尾校验值算下来应为 0） ——

fn crc16(data: &[u8]) -> u16 {
    let mut crc: u16 = 0;
    for &b in data {
        crc ^= (b as u16) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 { (crc << 1) ^ 0x8005 } else { crc << 1 };
        }
    }
    crc
}

// —— 密码表 ——

/// 类型 1：不需要密钥的固定表（参照 vgmstream clHCA）。
fn cipher_type1() -> [u8; 256] {
    let mut t = [0u8; 256];
    let mut v: u32 = 0;
    for slot in t.iter_mut().take(255).skip(1) {
        v = (v * 13 + 11) & 0xFF;
        if v == 0 || v == 0xFF {
            v = (v * 13 + 11) & 0xFF;
        }
        *slot = v as u8;
    }
    t[0] = 0;
    t[0xFF] = 0xFF;
    t
}

fn cipher56_row(key: u8) -> [u8; 16] {
    let mul = (((key & 1) << 3) | 5) as u32;
    let add = ((key & 0xE) | 1) as u32;
    let mut k = (key >> 4) as u32;
    let mut r = [0u8; 16];
    for slot in r.iter_mut() {
        k = (k * mul + add) & 0xF;
        *slot = k as u8;
    }
    r
}

/// 类型 56：由 56 位密钥生成（参照 FFmpeg hcadec.c）。
fn cipher_type56(key: u64) -> [u8; 256] {
    let mut keycode = key;
    if keycode != 0 {
        keycode -= 1;
    }
    let mut kc = [0u8; 8];
    for slot in kc.iter_mut().take(7) {
        *slot = (keycode & 0xFF) as u8;
        keycode >>= 8;
    }
    let seed = [
        kc[1], kc[1] ^ kc[6], kc[2] ^ kc[3], kc[2], kc[2] ^ kc[1], kc[3] ^ kc[4], kc[3], kc[3] ^ kc[2], //
        kc[4] ^ kc[5], kc[4], kc[4] ^ kc[3], kc[5] ^ kc[6], kc[5], kc[5] ^ kc[4], kc[6] ^ kc[1], kc[6], //
    ];
    let rows = cipher56_row(kc[0]);
    let mut base = [0u8; 256];
    for r in 0..16 {
        let cols = cipher56_row(seed[r]);
        let high = rows[r] << 4;
        for c in 0..16 {
            base[r * 16 + c] = high | cols[c];
        }
    }
    let mut t = [0u8; 256];
    let mut x: usize = 0;
    let mut pos = 1;
    for _ in 0..256 {
        x = (x + 17) & 0xFF;
        if base[x] != 0 && base[x] != 0xFF {
            t[pos] = base[x];
            pos += 1;
        }
    }
    t[0] = 0;
    t[0xFF] = 0xFF;
    t
}

// —— 文件头 ——

#[derive(Debug, Clone)]
struct Header {
    data_offset: usize,
    channels: usize,
    sample_rate: u32,
    block_count: usize,
    block_size: usize,
    /// 全部块的样本数（每声道，含前后静音），已核对不超过 u32 范围。
    samples: usize,
    encoder_delay: usize,
    encoder_padding: usize,
    track_count: usize,
    channel_config: u8,
    total_band_count: usize,
    base_band_count: usize,
    stereo_band_count: usize,
    bands_per_hfr_group: usize,
    ath_type: u16,
    ciph_type: u16,
    loop_info: Option<(usize, usize, usize, usize)>,
}

fn be16(d: &[u8], i: usize) -> Result<u16, String> {
    d.get(i..i + 2).map(|b| u16::from_be_bytes([b[0], b[1]])).ok_or_else(|| "HCA 文件头不完整".to_string())
}
fn be32(d: &[u8], i: usize) -> Result<u32, String> {
    d.get(i..i + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]])).ok_or_else(|| "HCA 文件头不完整".to_string())
}
fn byte(d: &[u8], i: usize) -> Result<u8, String> {
    d.get(i).copied().ok_or_else(|| "HCA 文件头不完整".to_string())
}

/// 解析文件头。`d` 至少含完整的文件头（可以只是文件开头一段），`total_len` 为整个文件的长度。
/// 头部给出的数量一律按溢出检查运算（漏洞审计报告复核 P1-03）：wasm32 的 usize 只有 32 位。
fn parse_header(d: &[u8], total_len: usize) -> Result<Header, String> {
    if be32(d, 0)? & MASK != T_HCA {
        return Err("不是 HCA 文件".into());
    }
    let version = be16(d, 4)?;
    if !(0x0103..=0x0300).contains(&version) {
        return Err(format!("不支持的 HCA 版本 {}.{}（支持 1.3–3.0）", version >> 8, version & 0xFF));
    }
    let data_offset = be16(d, 6)? as usize;
    if data_offset < 8 + 16 + 12 || data_offset > d.len() {
        return Err("HCA 文件头长度不合法".into());
    }
    let head = &d[..data_offset];
    if crc16(head) != 0 {
        return Err("HCA 文件头校验失败".into());
    }
    let end = data_offset - 2;
    let mut p = 8;
    if be32(head, p)? & MASK != T_FMT {
        return Err("HCA 文件头缺少 fmt 块".into());
    }
    let channels = byte(head, p + 4)? as usize;
    let sample_rate = (byte(head, p + 5)? as u32) << 16 | (byte(head, p + 6)? as u32) << 8 | byte(head, p + 7)? as u32;
    let block_count = be32(head, p + 8)? as usize;
    let encoder_delay = be16(head, p + 12)? as usize;
    let encoder_padding = be16(head, p + 14)? as usize;
    p += 16;
    if channels == 0 || channels > MAX_CHANNELS {
        return Err(format!("HCA 声道数不合法：{channels}"));
    }
    if sample_rate == 0 || sample_rate > 0x7F_FFFF {
        return Err("HCA 采样率不合法".into());
    }

    let block_size;
    let (track_count, channel_config, total, mut base, stereo, hfr);
    match be32(head, p)? & MASK {
        T_COMP => {
            block_size = be16(head, p + 4)? as usize;
            track_count = byte(head, p + 8)? as usize;
            channel_config = byte(head, p + 9)?;
            total = byte(head, p + 10)? as usize;
            base = byte(head, p + 11)? as usize;
            stereo = byte(head, p + 12)? as usize;
            hfr = byte(head, p + 13)? as usize;
            p += 16;
        }
        T_DEC => {
            block_size = be16(head, p + 4)? as usize;
            total = byte(head, p + 8)? as usize + 1;
            base = byte(head, p + 9)? as usize + 1;
            let packed = byte(head, p + 10)?;
            track_count = (packed >> 4) as usize;
            channel_config = packed & 0xF;
            if byte(head, p + 11)? == 0 {
                base = total;
            }
            if base > total {
                return Err("HCA 频带数不合法".into());
            }
            stereo = total - base;
            hfr = 0;
            p += 12;
        }
        _ => return Err("HCA 文件头缺少 comp 或 dec 块".into()),
    }
    if block_size < 8 {
        return Err("HCA 块长度不合法".into());
    }
    if total > 128 || base + stereo > total {
        return Err("HCA 频带数不合法".into());
    }

    let mut ath_type: u16 = if version >= 0x0200 { 0 } else { 1 };
    let mut ciph_type: u16 = 0;
    let mut loop_info = None;
    while p + 4 <= end {
        match be32(head, p)? & MASK {
            T_VBR => p += 8,
            T_ATH => {
                ath_type = be16(head, p + 4)?;
                p += 6;
            }
            T_LOOP => {
                let start = be32(head, p + 4)? as usize;
                let stop = be32(head, p + 8)? as usize;
                let start_delay = be16(head, p + 12)? as usize;
                let end_padding = be16(head, p + 14)? as usize;
                if start > stop || stop >= block_count {
                    return Err("HCA 循环块号不合法".into());
                }
                if end_padding > SAMPLES_PER_BLOCK {
                    return Err("HCA 循环末尾填充不合法".into());
                }
                loop_info = Some((start, stop, start_delay, end_padding));
                p += 16;
            }
            T_CIPH => {
                ciph_type = be16(head, p + 4)?;
                p += 6;
            }
            T_RVA => p += 8,
            T_COMM => p += 5 + byte(head, p + 4)? as usize,
            T_PAD => break,
            _ => break,
        }
    }
    if ath_type > 1 {
        return Err(format!("不支持的 ATH 类型 {ath_type}"));
    }
    if ![0, 1, 56].contains(&ciph_type) {
        return Err(format!("不支持的加密类型 {ciph_type}"));
    }
    let track_count = track_count.max(1);
    let hfr_groups = if hfr > 0 { (total - base - stereo).div_ceil(hfr) } else { 0 };
    if base + stereo + hfr_groups > 128 {
        return Err("HCA 频带数不合法".into());
    }
    if block_count.checked_mul(block_size).and_then(|n| n.checked_add(data_offset)).is_none_or(|n| n > total_len) {
        return Err("HCA 数据不完整".into());
    }
    // 交付布局以 u32 记每声道样本数：超出即拒绝，不在后面截断
    let samples = block_count.checked_mul(SAMPLES_PER_BLOCK).filter(|&n| n as u64 <= u32::MAX as u64).ok_or("HCA 样本数超出范围")?;
    if samples < encoder_delay + encoder_padding {
        return Err("HCA 前后静音长度不合法".into());
    }
    Ok(Header {
        data_offset, channels, sample_rate, block_count, block_size, samples, encoder_delay, encoder_padding, track_count, channel_config,
        total_band_count: total, base_band_count: base, stereo_band_count: stereo, bands_per_hfr_group: hfr, ath_type, ciph_type, loop_info,
    })
}

// —— 位读取（高位在前；越过末尾读到 0，可回退） ——

struct Bits<'a> {
    data: &'a [u8],
    pos: i64,
}

impl Bits<'_> {
    fn read(&mut self, n: u32) -> i32 {
        let mut v: i32 = 0;
        for _ in 0..n {
            let byte = (self.pos >> 3) as usize;
            let bit = if self.pos >= 0 && byte < self.data.len() { (self.data[byte] >> (7 - (self.pos & 7))) & 1 } else { 0 };
            v = (v << 1) | bit as i32;
            self.pos += 1;
        }
        v
    }
    fn skip(&mut self, n: i64) {
        self.pos += n;
    }
}

// —— 逆变换：128 点半长 IMDCT（经 64 点复数 FFT 计算 DCT-IV） ——

struct Imdct {
    pre: [(f32, f32); 64],
    post: [(f32, f32); 64],
    fft: [(f32, f32); 32],
    rev: [usize; 64],
}

impl Imdct {
    fn new() -> Self {
        let n = 128.0f64;
        let mut pre = [(0.0, 0.0); 64];
        let mut post = [(0.0, 0.0); 64];
        for i in 0..64 {
            let a = -std::f64::consts::PI * (i as f64 + 0.25) / n;
            pre[i] = (a.cos() as f32, a.sin() as f32);
            let b = -std::f64::consts::PI * i as f64 / n;
            post[i] = (b.cos() as f32, b.sin() as f32);
        }
        let mut fft = [(0.0, 0.0); 32];
        for (k, slot) in fft.iter_mut().enumerate() {
            let a = -2.0 * std::f64::consts::PI * k as f64 / 64.0;
            *slot = (a.cos() as f32, a.sin() as f32);
        }
        let mut rev = [0usize; 64];
        for (i, slot) in rev.iter_mut().enumerate() {
            *slot = (i as u8).reverse_bits() as usize >> 2;
        }
        Imdct { pre, post, fft, rev }
    }

    /// DCT-IV：u[k] = Σ x[n]·cos(π/128·(n+½)(k+½))。
    fn dct4(&self, x: &[f32; 128], u: &mut [f32; 128]) {
        let mut z = [(0.0f32, 0.0f32); 64];
        for n in 0..64 {
            let (re, im) = (x[2 * n], x[127 - 2 * n]);
            let (c, s) = self.pre[n];
            z[self.rev[n]] = (re * c - im * s, re * s + im * c);
        }
        let mut len = 2;
        while len <= 64 {
            for start in (0..64).step_by(len) {
                for k in 0..len / 2 {
                    let (wr, wi) = self.twiddle(k, len);
                    let a = z[start + k];
                    let b = z[start + k + len / 2];
                    let t = (b.0 * wr - b.1 * wi, b.0 * wi + b.1 * wr);
                    z[start + k] = (a.0 + t.0, a.1 + t.1);
                    z[start + k + len / 2] = (a.0 - t.0, a.1 - t.1);
                }
            }
            len *= 2;
        }
        for k in 0..64 {
            let (re, im) = z[k];
            let (c, s) = self.post[k];
            let (yr, yi) = (re * c - im * s, re * s + im * c);
            u[2 * k] = yr;
            u[127 - 2 * k] = -yi;
        }
    }

    fn twiddle(&self, k: usize, len: usize) -> (f32, f32) {
        // e^{-2πi·k/len} = fft[k·(64/len)]（fft 存的是 64 点的前半周期）
        self.fft[k * (64 / len)]
    }

    /// 半长逆 MDCT（与 FFmpeg av_tx 的 AV_TX_FLOAT_MDCT 逆变换同一输出约定，比例 1/8）：
    /// 输出为 DCT-IV 结果逆序再乘 1/8（以本机 ffmpeg 解码结果逐样本核对过符号与顺序）。
    fn half(&self, x: &[f32; 128], out: &mut [f32; 128]) {
        let mut u = [0.0f32; 128];
        self.dct4(x, &mut u);
        for i in 0..128 {
            out[i] = u[127 - i] * 0.125;
        }
    }
}

// —— 解码 ——

struct Channel {
    base: [f32; 128],
    factors: [f32; 128],
    imdct_in: [f32; 128],
    imdct_out: [f32; 128],
    prev: [f32; 128],
    scale_factors: [i32; 128],
    scale: [u8; 128],
    intensity: [u8; 8],
    count: usize,
    chan_type: u8,
}

struct Decoder<'a> {
    h: &'a Header,
    ath: [u8; 128],
    cipher: Option<[u8; 256]>,
    channels: Vec<Channel>,
    hfr_groups: usize,
    imdct: Imdct,
}

impl<'a> Decoder<'a> {
    fn new(h: &'a Header, key: Option<u64>) -> Result<Self, String> {
        let cipher = match h.ciph_type {
            0 => None,
            1 => Some(cipher_type1()),
            _ => match key {
                Some(k) if k != 0 => Some(cipher_type56(k)),
                _ => return Err("HCA 为类型 56 加密，缺少 hcaKey".into()),
            },
        };
        let mut ath = [0u8; 128];
        if h.ath_type == 1 {
            let mut acc: u32 = 0;
            for i in 0..128 {
                acc += h.sample_rate;
                let index = (acc >> 13) as usize;
                if index >= 654 {
                    ath[i..].fill(0xFF);
                    break;
                }
                ath[i] = ATH_BASE_CURVE[index];
            }
        }
        // 声道类型：0 单独，1 立体声主声道，2 立体声副声道（强度立体声）
        let mut types = [0u8; MAX_CHANNELS];
        let per_track = h.channels / h.track_count;
        if h.stereo_band_count > 0 && per_track > 1 {
            for t in 0..h.track_count {
                let x = &mut types[t * per_track..];
                match per_track {
                    2 | 3 => {
                        x[0] = 1;
                        x[1] = 2;
                    }
                    4 => {
                        x[0] = 1;
                        x[1] = 2;
                        if h.channel_config == 0 {
                            x[2] = 1;
                            x[3] = 2;
                        }
                    }
                    5 => {
                        x[0] = 1;
                        x[1] = 2;
                        if h.channel_config <= 2 {
                            x[3] = 1;
                            x[4] = 2;
                        }
                    }
                    6 | 7 => {
                        x[0] = 1;
                        x[1] = 2;
                        x[4] = 1;
                        x[5] = 2;
                    }
                    8 => {
                        x[0] = 1;
                        x[1] = 2;
                        x[4] = 1;
                        x[5] = 2;
                        x[6] = 1;
                        x[7] = 2;
                    }
                    _ => {}
                }
            }
        }
        let hfr_groups = if h.bands_per_hfr_group > 0 { (h.total_band_count - h.base_band_count - h.stereo_band_count).div_ceil(h.bands_per_hfr_group) } else { 0 };
        let channels = (0..h.channels)
            .map(|i| Channel {
                base: [0.0; 128], factors: [0.0; 128], imdct_in: [0.0; 128], imdct_out: [0.0; 128], prev: [0.0; 128],
                scale_factors: [0; 128], scale: [0; 128], intensity: [0; 8],
                count: h.base_band_count + if types[i] != 2 { h.stereo_band_count } else { 0 },
                chan_type: types[i],
            })
            .collect();
        Ok(Decoder { h, ath, cipher, channels, hfr_groups, imdct: Imdct::new() })
    }

    fn unpack(&mut self, c: usize, bits: &mut Bits, noise: i32) {
        let hfr_off = self.h.base_band_count + self.h.stereo_band_count;
        let hfr_groups = self.hfr_groups;
        let ch = &mut self.channels[c];
        let delta_bits = bits.read(3);
        if delta_bits > 5 {
            for i in 0..ch.count {
                ch.scale_factors[i] = bits.read(6);
            }
        } else if delta_bits > 0 {
            let mut factor = bits.read(6);
            let max = (1 << delta_bits) - 1;
            let half = max >> 1;
            ch.scale_factors[0] = factor;
            for i in 1..ch.count {
                let delta = bits.read(delta_bits as u32);
                if delta == max {
                    factor = bits.read(6);
                } else {
                    factor += delta - half;
                }
                factor = factor.clamp(0, 63);
                ch.scale_factors[i] = factor;
            }
        } else {
            ch.scale_factors = [0; 128];
        }
        if ch.chan_type == 2 {
            ch.intensity[0] = bits.read(4) as u8;
            if ch.intensity[0] < 15 {
                for i in 1..8 {
                    ch.intensity[i] = bits.read(4) as u8;
                }
            }
        } else {
            for i in 0..hfr_groups {
                ch.scale_factors[hfr_off + i] = bits.read(6);
            }
        }
        for i in 0..ch.count {
            let s = ch.scale_factors[i];
            ch.scale[i] = if s != 0 {
                let v = self.ath[i] as i32 + ((noise + i as i32) >> 8) - ((s * 5) >> 1) + 2;
                SCALE_TABLE[v.clamp(0, 58) as usize]
            } else {
                0
            };
        }
        for i in ch.count..128 {
            ch.scale[i] = 0;
        }
        for i in 0..ch.count {
            ch.base[i] = DEQUANTIZER_SCALING_TABLE[ch.scale_factors[i] as usize] * QUANT_STEP_SIZE[ch.scale[i] as usize];
        }
    }

    fn dequantize(ch: &mut Channel, bits: &mut Bits) {
        for i in 0..ch.count {
            let s = ch.scale[i] as usize;
            let nb = MAX_BITS_TABLE[s] as u32;
            let mut value = bits.read(nb);
            let factor = if s > 7 {
                value = (1 - ((value & 1) << 1)) * (value >> 1);
                if value == 0 {
                    bits.skip(-1);
                }
                value as f32
            } else {
                let idx = (value + ((s as i32) << 4)) as usize;
                bits.skip(QUANT_SPECTRUM_BITS[idx] as i64 - nb as i64);
                QUANT_SPECTRUM_VALUE[idx] as f32
            };
            ch.factors[i] = factor;
        }
        for i in ch.count..128 {
            ch.factors[i] = 0.0;
        }
        for i in 0..128 {
            ch.imdct_in[i] = ch.factors[i] * ch.base[i];
        }
    }

    fn reconstruct_hfr(&mut self, c: usize) {
        let h = self.h;
        let ch = &mut self.channels[c];
        if ch.chan_type == 2 || h.bands_per_hfr_group == 0 {
            return;
        }
        let start = h.base_band_count + h.stereo_band_count;
        let mut k = start;
        let mut l = start as isize - 1;
        'groups: for i in 0..self.hfr_groups {
            for _ in 0..h.bands_per_hfr_group {
                if k >= h.total_band_count || l < 0 {
                    continue 'groups;
                }
                let d = (ch.scale_factors[start + i] - ch.scale_factors[l as usize]).clamp(-64, 63);
                ch.imdct_in[k] = SCALE_CONVERSION_TABLE[(SCALE_CONV_BIAS + d) as usize] * ch.imdct_in[l as usize];
                k += 1;
                l -= 1;
            }
        }
        ch.imdct_in[127] = 0.0;
    }

    fn intensity(&mut self, c: usize, index: usize) {
        let h = self.h;
        let (left, right) = self.channels.split_at_mut(c + 1);
        let (c1, c2) = (&mut left[c], &mut right[0]);
        if c1.chan_type != 1 || h.stereo_band_count == 0 {
            return;
        }
        let ratio_l = INTENSITY_RATIO_TABLE[c2.intensity[index] as usize];
        let ratio_r = ratio_l - 2.0;
        for b in 0..h.total_band_count - h.base_band_count {
            let i = h.base_band_count + b;
            c2.imdct_in[i] = c1.imdct_in[i] * ratio_r;
            c1.imdct_in[i] *= ratio_l;
        }
    }

    fn imdct(imdct: &Imdct, ch: &mut Channel, out: &mut [f32]) {
        imdct.half(&ch.imdct_in, &mut ch.imdct_out);
        for k in 0..64 {
            let s0 = ch.prev[64 + k];
            let s1 = ch.imdct_out[63 - k];
            let wi = WINDOW[k];
            let wj = WINDOW[127 - k];
            out[k] = s0 * wj - s1 * wi;
            out[127 - k] = s0 * wi + s1 * wj;
        }
        ch.prev = ch.imdct_out;
    }

    fn block(&mut self, index: usize, raw: &[u8], out: &mut [Vec<f32>]) -> Result<(), String> {
        // 校验在解密之前、针对块的原始字节（参照 vgmstream clHCA）
        if crc16(raw) != 0 {
            return Err(format!("HCA 第 {index} 块校验失败（数据损坏）"));
        }
        let mut data = raw.to_vec();
        if let Some(table) = &self.cipher {
            for b in data.iter_mut() {
                *b = table[*b as usize];
            }
        }
        let mut bits = Bits { data: &data, pos: 0 };
        if bits.read(16) != 0xFFFF {
            return Err(format!("HCA 第 {index} 块解密后缺少同步字（密钥不对或数据损坏）"));
        }
        let noise = (bits.read(9) << 8) - bits.read(7);
        for c in 0..self.h.channels {
            self.unpack(c, &mut bits, noise);
        }
        let at = index * SAMPLES_PER_BLOCK;
        for sub in 0..8 {
            for ch in self.channels.iter_mut() {
                Self::dequantize(ch, &mut bits);
            }
            for c in 0..self.h.channels {
                self.reconstruct_hfr(c);
            }
            for c in 0..self.h.channels.saturating_sub(1) {
                self.intensity(c, sub);
            }
            for (c, ch) in self.channels.iter_mut().enumerate() {
                let start = at + sub * 128;
                Self::imdct(&self.imdct, ch, &mut out[c][start..start + 128]);
            }
        }
        Ok(())
    }
}

/// 读 HCA 文件头里的基本信息（不解码）：声道数、采样率、去掉前后静音后的样本数、是否需要密钥。
/// `head` 可以只是文件开头一段（至少含完整文件头），`total_len` 为整个文件的长度。
pub fn probe(head: &[u8], total_len: usize) -> Result<(u32, u32, u64, bool), String> {
    let h = parse_header(head, total_len)?;
    let frames = (h.samples - h.encoder_delay - h.encoder_padding) as u64;
    Ok((h.channels as u32, h.sample_rate, frames, h.ciph_type == 56))
}

/// 解码后各声道 f32 样本的总字节数。
fn decoded_bytes(h: &Header) -> u64 {
    (h.samples - h.encoder_delay - h.encoder_padding) as u64 * h.channels as u64 * 4
}

/// 整段解码。`key` 为类型 56 的 64 位密钥（取自资源包内的 `<VPath>.meta.json`，Q56）。
/// `max_bytes` 为调用方按预算批准的解码后字节数：头部算出的结果超出即拒绝，在分配之前判定。
pub fn decode(data: &[u8], key: Option<u64>, max_bytes: u64) -> Result<Pcm, String> {
    let h = parse_header(data, data.len())?;
    let need = decoded_bytes(&h);
    if need > max_bytes {
        return Err(format!("HCA 解码后为 {need} 字节，超出获准的 {max_bytes} 字节"));
    }
    if usize::try_from(h.samples as u64 * 4).is_err() {
        return Err("HCA 样本数超出范围".into());
    }
    let mut decoder = Decoder::new(&h, key)?;
    let mut full: Vec<Vec<f32>> = (0..h.channels).map(|_| vec![0.0f32; h.samples]).collect();
    for b in 0..h.block_count {
        let at = h.data_offset + b * h.block_size;
        decoder.block(b, &data[at..at + h.block_size], &mut full)?;
    }
    // 去掉编码器前置静音与末尾填充（原地裁剪，不另复制一份）；循环点换算为样本位置（参照 vgmstream clHCA）
    let count = h.samples - h.encoder_delay - h.encoder_padding;
    for c in &mut full {
        c.truncate(h.encoder_delay + count);
        c.drain(..h.encoder_delay);
    }
    let loop_points = match h.loop_info {
        None => None,
        Some((start_block, end_block, start_delay, end_padding)) => {
            // 块号已核对小于块数、末尾填充不超过一块，以下按 i64 运算不会溢出
            let block = SAMPLES_PER_BLOCK as i64;
            let start = start_block as i64 * block + start_delay as i64 - h.encoder_delay as i64;
            let end = end_block as i64 * block + (block - end_padding as i64) - h.encoder_delay as i64;
            if start < 0 || end <= start || end > count as i64 {
                return Err(format!("HCA 循环点超出范围：{start}–{end}（共 {count} 个样本）"));
            }
            Some((start as u32, end as u32))
        }
    };
    Ok(Pcm { sample_rate: h.sample_rate, channels: full, loop_points })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn direct_dct4(x: &[f32; 128]) -> [f32; 128] {
        let mut u = [0.0f32; 128];
        for (k, slot) in u.iter_mut().enumerate() {
            let mut s = 0.0f64;
            for (n, &v) in x.iter().enumerate() {
                s += v as f64 * (std::f64::consts::PI / 128.0 * (n as f64 + 0.5) * (k as f64 + 0.5)).cos();
            }
            *slot = s as f32;
        }
        u
    }

    #[test]
    fn dct4_matches_definition() {
        let imdct = Imdct::new();
        let mut x = [0.0f32; 128];
        for (i, v) in x.iter_mut().enumerate() {
            *v = ((i * 37 % 23) as f32 - 11.0) * 0.1;
        }
        let mut u = [0.0f32; 128];
        imdct.dct4(&x, &mut u);
        let r = direct_dct4(&x);
        for i in 0..128 {
            assert!((u[i] - r[i]).abs() < 1e-3, "第 {i} 项：{} 与 {}", u[i], r[i]);
        }
    }

    #[test]
    fn crc16_check_value() {
        // CRC-16/UMTS（多项式 0x8005、初值 0、不反射）的标准校验值
        assert_eq!(crc16(b"123456789"), 0xFEE8);
    }

    #[test]
    fn cipher_tables_are_permutations() {
        for t in [cipher_type1(), cipher_type56(0x0123_4567_89AB_CDEF)] {
            let mut seen = [false; 256];
            for &v in t.iter() {
                assert!(!seen[v as usize]);
                seen[v as usize] = true;
            }
            assert_eq!((t[0], t[255]), (0, 255));
        }
    }

    /// 自造一个全静音的最小 HCA：每块所有声道的缩放因子位数为 0。
    fn silent(blocks: u32, delay: u16, padding: u16, looping: Option<(u32, u32, u16, u16)>, ciph: u16) -> Vec<u8> {
        let mut h = Vec::new();
        h.extend_from_slice(b"HCA\0");
        h.extend_from_slice(&0x0200u16.to_be_bytes());
        h.extend_from_slice(&0u16.to_be_bytes()); // 数据偏移，稍后回填
        h.extend_from_slice(b"fmt\0");
        h.push(2);
        h.extend_from_slice(&[0x00, 0xAC, 0x44]);
        h.extend_from_slice(&blocks.to_be_bytes());
        h.extend_from_slice(&delay.to_be_bytes());
        h.extend_from_slice(&padding.to_be_bytes());
        h.extend_from_slice(b"comp");
        h.extend_from_slice(&16u16.to_be_bytes());
        h.extend_from_slice(&[1, 15, 1, 0, 32, 32, 0, 0, 0, 0]);
        if let Some((s, e, d, p)) = looping {
            h.extend_from_slice(b"loop");
            h.extend_from_slice(&s.to_be_bytes());
            h.extend_from_slice(&e.to_be_bytes());
            h.extend_from_slice(&d.to_be_bytes());
            h.extend_from_slice(&p.to_be_bytes());
        }
        h.extend_from_slice(b"ciph");
        h.extend_from_slice(&ciph.to_be_bytes());
        let offset = (h.len() + 2) as u16;
        h[6..8].copy_from_slice(&offset.to_be_bytes());
        let crc = crc16(&h);
        h.extend_from_slice(&crc.to_be_bytes());
        for _ in 0..blocks {
            // 同步字 + 噪声级 16 位 + 两个声道各 3 位 0，其余为 0，末两字节为校验值
            let mut b = vec![0u8; 16];
            b[0] = 0xFF;
            b[1] = 0xFF;
            let crc = crc16(&b[..14]);
            b[14..16].copy_from_slice(&crc.to_be_bytes());
            h.extend_from_slice(&b);
        }
        h
    }

    #[test]
    fn silent_file_decodes_trims_and_loops() {
        let data = silent(4, 100, 28, Some((1, 2, 10, 24)), 0);
        let pcm = decode(&data, None, u64::MAX).unwrap();
        assert_eq!(pcm.sample_rate, 44100);
        assert_eq!(pcm.channels.len(), 2);
        assert_eq!(pcm.channels[0].len(), 4 * 1024 - 128);
        assert!(pcm.channels.iter().all(|c| c.iter().all(|&s| s == 0.0)));
        assert_eq!(pcm.loop_points, Some((1024 + 10 - 100, 2 * 1024 + (1024 - 24) - 100)));
        assert_eq!(probe(&data, data.len()).unwrap(), (2, 44100, 4 * 1024 - 128, false));
        // 只交文件头也能读出基本信息
        let head = u16::from_be_bytes([data[6], data[7]]) as usize;
        assert_eq!(probe(&data[..head], data.len()).unwrap(), (2, 44100, 4 * 1024 - 128, false));
    }

    #[test]
    fn decoded_size_is_checked_before_allocation() {
        let data = silent(4, 100, 28, None, 0);
        let need = (4 * 1024 - 128) as u64 * 2 * 4;
        assert!(decode(&data, None, need).is_ok());
        assert!(decode(&data, None, need - 1).unwrap_err().contains("超出获准"));
    }

    #[test]
    fn header_arithmetic_is_checked() {
        // 块数乘每块样本数超出 u32：只给文件头、声称整个文件足够长，也在解析时拒绝
        let data = silent(1, 0, 0, None, 0);
        let head = u16::from_be_bytes([data[6], data[7]]) as usize;
        let mut huge = data[..head].to_vec();
        huge[16..20].copy_from_slice(&(1u32 << 22).to_be_bytes());
        let crc = crc16(&huge[..head - 2]);
        huge[head - 2..head].copy_from_slice(&crc.to_be_bytes());
        assert!(probe(&huge, usize::MAX / 2).unwrap_err().contains("样本数超出范围"));
        // 循环末尾填充超过一块
        assert!(decode(&silent(4, 0, 0, Some((1, 2, 0, 1025)), 0), None, u64::MAX).unwrap_err().contains("末尾填充"));
    }

    #[test]
    fn rejects_bad_input() {
        assert!(decode(b"nope", None, u64::MAX).is_err());
        let mut data = silent(2, 0, 0, None, 0);
        let n = data.len();
        data[n - 3] ^= 1;
        assert!(decode(&data, None, u64::MAX).unwrap_err().contains("校验失败"));
        assert!(decode(&silent(2, 0, 0, None, 56), None, u64::MAX).unwrap_err().contains("hcaKey"));
        assert!(decode(&silent(2, 0, 0, Some((0, 5, 0, 0)), 0), None, u64::MAX).is_err());
    }
}

