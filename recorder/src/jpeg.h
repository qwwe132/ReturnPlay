#pragma once

#include <cstdint>
#include <string>
#include <vector>

// BGRA 이미지를 WIC 로 JPEG 인코딩한다 (quality 0~100). 실패하면 빈 벡터.
// WIC 는 호출 스레드에서 COM 이 초기화되어 있어야 한다.
std::vector<uint8_t> encode_jpeg_bgra(const uint8_t *bgra, uint32_t width, uint32_t height, uint32_t stride,
				      int quality);

std::string base64_encode(const std::vector<uint8_t> &data);
