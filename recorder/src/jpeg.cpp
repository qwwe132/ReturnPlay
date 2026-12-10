#include "jpeg.h"

#include <windows.h>
#include <wincodec.h>
#include <objidl.h>

template<class T> struct ComPtr {
	T *p = nullptr;
	~ComPtr()
	{
		if (p)
			p->Release();
	}
	T **operator&() { return &p; }
	T *operator->() { return p; }
	operator T *() { return p; }
};

std::vector<uint8_t> encode_jpeg_bgra(const uint8_t *bgra, uint32_t width, uint32_t height, uint32_t stride,
				      int quality)
{
	std::vector<uint8_t> out;

	// WIC JPEG 인코더는 24비트 BGR 을 받으므로 알파를 뺀다
	std::vector<uint8_t> bgr((size_t)width * height * 3);
	for (uint32_t y = 0; y < height; y++) {
		const uint8_t *src = bgra + (size_t)y * stride;
		uint8_t *dst = bgr.data() + (size_t)y * width * 3;
		for (uint32_t x = 0; x < width; x++) {
			dst[0] = src[0];
			dst[1] = src[1];
			dst[2] = src[2];
			src += 4;
			dst += 3;
		}
	}

	ComPtr<IWICImagingFactory> factory;
	if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory))))
		return out;
	ComPtr<IStream> stream;
	if (FAILED(CreateStreamOnHGlobal(nullptr, TRUE, &stream)))
		return out;
	ComPtr<IWICBitmapEncoder> encoder;
	if (FAILED(factory->CreateEncoder(GUID_ContainerFormatJpeg, nullptr, &encoder)))
		return out;
	if (FAILED(encoder->Initialize(stream, WICBitmapEncoderNoCache)))
		return out;
	ComPtr<IWICBitmapFrameEncode> frame;
	ComPtr<IPropertyBag2> props;
	if (FAILED(encoder->CreateNewFrame(&frame, &props)))
		return out;

	PROPBAG2 opt = {};
	opt.pstrName = const_cast<LPOLESTR>(L"ImageQuality");
	VARIANT v;
	VariantInit(&v);
	v.vt = VT_R4;
	v.fltVal = (quality < 0 ? 80 : (quality > 100 ? 100 : quality)) / 100.0f;
	props->Write(1, &opt, &v);

	if (FAILED(frame->Initialize(props)))
		return out;
	if (FAILED(frame->SetSize(width, height)))
		return out;
	WICPixelFormatGUID fmt = GUID_WICPixelFormat24bppBGR;
	if (FAILED(frame->SetPixelFormat(&fmt)) || fmt != GUID_WICPixelFormat24bppBGR)
		return out;
	if (FAILED(frame->WritePixels(height, width * 3, (UINT)bgr.size(), bgr.data())))
		return out;
	if (FAILED(frame->Commit()) || FAILED(encoder->Commit()))
		return out;

	HGLOBAL mem = nullptr;
	if (FAILED(GetHGlobalFromStream(stream, &mem)))
		return out;
	STATSTG st = {};
	stream->Stat(&st, STATFLAG_NONAME);
	size_t size = (size_t)st.cbSize.QuadPart;
	void *ptr = GlobalLock(mem);
	if (ptr) {
		out.assign((uint8_t *)ptr, (uint8_t *)ptr + size);
		GlobalUnlock(mem);
	}
	return out;
}

std::string base64_encode(const std::vector<uint8_t> &data)
{
	static const char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	std::string s;
	s.reserve((data.size() + 2) / 3 * 4);
	size_t i = 0;
	for (; i + 2 < data.size(); i += 3) {
		uint32_t n = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
		s += tbl[(n >> 18) & 63];
		s += tbl[(n >> 12) & 63];
		s += tbl[(n >> 6) & 63];
		s += tbl[n & 63];
	}
	if (i < data.size()) {
		uint32_t n = data[i] << 16;
		if (i + 1 < data.size())
			n |= data[i + 1] << 8;
		s += tbl[(n >> 18) & 63];
		s += tbl[(n >> 12) & 63];
		s += (i + 1 < data.size()) ? tbl[(n >> 6) & 63] : '=';
		s += '=';
	}
	return s;
}
