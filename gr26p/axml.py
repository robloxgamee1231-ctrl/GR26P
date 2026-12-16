"""Pure-Python Android Binary XML (AXML) parser, AST editor, and writer.

Supports full round-trip decoding and re-encoding of compiled AndroidManifest.xml
files without apktool or aapt, avoiding resource-name failures in third-party SDKs.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import struct
from typing import Any, Optional

RES_XML_TYPE = 0x0003
RES_STRING_POOL_TYPE = 0x0001
RES_XML_START_NAMESPACE_TYPE = 0x0100
RES_XML_END_NAMESPACE_TYPE = 0x0101
RES_XML_START_ELEMENT_TYPE = 0x0102
RES_XML_END_ELEMENT_TYPE = 0x0103
RES_XML_CDATA_TYPE = 0x0104
RES_XML_RESOURCE_MAP_TYPE = 0x0180

UTF8_FLAG = 0x00000100
NO_INDEX = 0xFFFFFFFF

TYPE_NULL = 0x00
TYPE_REFERENCE = 0x01
TYPE_ATTRIBUTE = 0x02
TYPE_STRING = 0x03
TYPE_FLOAT = 0x04
TYPE_DIMENSION = 0x05
TYPE_FRACTION = 0x06
TYPE_INT_DEC = 0x10
TYPE_INT_HEX = 0x11
TYPE_INT_BOOLEAN = 0x12

ANDROID_NS = "http://schemas.android.com/apk/res/android"

# Verified android.R.attr resource IDs from AOSP public.xml / aapt output.
ANDROID_ATTR_IDS: dict[str, int] = {
    "name": 0x01010003,
    "exported": 0x01010010,
    "authorities": 0x01010018,
    "initOrder": 0x0101001A,
    "screenOrientation": 0x0101001E,
    "configChanges": 0x0101001F,
    "value": 0x01010024,
    "minSdkVersion": 0x0101020C,
    "versionCode": 0x0101021B,
    "versionName": 0x0101021C,
    "targetSdkVersion": 0x01010270,
    "glEsVersion": 0x01010281,
    "required": 0x0101028E,
    "isGame": 0x010103F4,
    "extractNativeLibs": 0x010104EA,
    "resizeableActivity": 0x010104F6,
    "appCategory": 0x01010545,
    "compileSdkVersion": 0x01010572,
    "compileSdkVersionCodename": 0x01010573,
    "appComponentFactory": 0x0101057A,
}

# Reverse lookup for diagnostics
ATTR_NAMES_BY_ID: dict[int, str] = {v: k for k, v in ANDROID_ATTR_IDS.items()}

SCREEN_ORIENTATION_VALUES: dict[str, int] = {
    "unspecified": -1,
    "landscape": 0,
    "portrait": 1,
    "user": 2,
    "behind": 3,
    "sensor": 4,
    "nosensor": 5,
    "sensorLandscape": 6,
    "sensorPortrait": 7,
    "reverseLandscape": 8,
    "reversePortrait": 9,
    "fullSensor": 10,
    "userLandscape": 11,
    "userPortrait": 12,
    "fullUser": 13,
    "locked": 14,
}

# configChanges bits that keep Unity alive across Chromebook resize & keyboard dock/undock
CONFIG_KEYBOARD = 0x0010
CONFIG_KEYBOARD_HIDDEN = 0x0020
CONFIG_ORIENTATION = 0x0080
CONFIG_SCREEN_LAYOUT = 0x0100
CONFIG_SCREEN_SIZE = 0x0400
CONFIG_SMALLEST_SCREEN_SIZE = 0x0800
CHROMEBOOK_CONFIG_CHANGES_MASK = (
    CONFIG_KEYBOARD
    | CONFIG_KEYBOARD_HIDDEN
    | CONFIG_ORIENTATION
    | CONFIG_SCREEN_LAYOUT
    | CONFIG_SCREEN_SIZE
    | CONFIG_SMALLEST_SCREEN_SIZE
)

# Features Chromebooks often lack; marking required=false prevents install rejection.
OPTIONAL_CHROMEBOOK_FEATURES: tuple[str, ...] = (
    "android.hardware.touchscreen",
    "android.hardware.touchscreen.multitouch",
    "android.hardware.touchscreen.multitouch.distinct",
    "android.hardware.touchscreen.multitouch.jazzhand",
    "android.hardware.faketouch",
    "android.hardware.microphone",
    "android.hardware.camera",
    "android.hardware.camera.any",
    "android.hardware.camera.autofocus",
    "android.hardware.camera.flash",
    "android.hardware.camera.front",
    "android.hardware.sensor.accelerometer",
    "android.hardware.sensor.gyroscope",
    "android.hardware.sensor.compass",
    "android.hardware.sensor.proximity",
    "android.hardware.sensor.light",
    "android.hardware.location",
    "android.hardware.location.gps",
    "android.hardware.location.network",
    "android.hardware.telephony",
    "android.hardware.bluetooth",
    "android.hardware.nfc",
    "android.hardware.vibrator",
)


class AxmlError(ValueError):
    """Raised when binary XML data is malformed or unsupported."""


@dataclass
class AxmlNamespace:
    prefix: str
    uri: str
    line_number: int = 1


@dataclass
class AxmlAttribute:
    ns_uri: Optional[str]
    name: str
    value_type: int
    value: Any  # str when TYPE_STRING, int otherwise (bool stored as 0xFFFFFFFF/0)
    raw_value: Optional[str] = None
    res_id: Optional[int] = None

    def as_bool(self) -> Optional[bool]:
        if self.value_type == TYPE_INT_BOOLEAN:
            return int(self.value) != 0
        return None

    def as_int(self) -> Optional[int]:
        if self.value_type in (TYPE_INT_DEC, TYPE_INT_HEX):
            return int(self.value) & 0xFFFFFFFF
        return None

    def as_signed_int(self) -> Optional[int]:
        if self.value_type in (TYPE_INT_DEC, TYPE_INT_HEX):
            v = int(self.value) & 0xFFFFFFFF
            return v - 0x100000000 if v >= 0x80000000 else v
        return None

    def as_str(self) -> Optional[str]:
        if self.value_type == TYPE_STRING and isinstance(self.value, str):
            return self.value
        if self.raw_value is not None:
            return self.raw_value
        return None

    def display_value(self) -> Any:
        if self.value_type == TYPE_STRING:
            return self.value
        if self.value_type == TYPE_INT_BOOLEAN:
            return int(self.value) != 0
        if self.value_type == TYPE_INT_DEC:
            return self.as_signed_int()
        if self.value_type == TYPE_INT_HEX:
            return f"0x{int(self.value) & 0xFFFFFFFF:x}"
        if self.value_type == TYPE_REFERENCE:
            return f"@0x{int(self.value) & 0xFFFFFFFF:08x}"
        return self.value


@dataclass
class AxmlElement:
    tag: str
    ns_uri: Optional[str] = None
    attributes: list[AxmlAttribute] = field(default_factory=list)
    children: list[AxmlElement | AxmlCdata] = field(default_factory=list)
    start_namespaces: list[AxmlNamespace] = field(default_factory=list)
    line_number: int = 1
    end_line_number: int = 1
    comment: Optional[str] = None
    id_attr_name: Optional[tuple[Optional[str], str]] = None
    class_attr_name: Optional[tuple[Optional[str], str]] = None
    style_attr_name: Optional[tuple[Optional[str], str]] = None

    def get_attr(self, name: str, ns_uri: Optional[str] = ANDROID_NS) -> Optional[AxmlAttribute]:
        for attr in self.attributes:
            if attr.name == name and attr.ns_uri == ns_uri:
                return attr
        return None

    def set_attr(
        self,
        name: str,
        value_type: int,
        value: Any,
        *,
        ns_uri: Optional[str] = ANDROID_NS,
        res_id: Optional[int] = None,
        raw_value: Optional[str] = None,
    ) -> AxmlAttribute:
        if res_id is None and ns_uri == ANDROID_NS:
            res_id = ANDROID_ATTR_IDS.get(name)
        if value_type == TYPE_STRING and raw_value is None:
            raw_value = str(value)
        if value_type == TYPE_INT_BOOLEAN:
            value = 0xFFFFFFFF if bool(value) else 0
            raw_value = None
        existing = self.get_attr(name, ns_uri)
        if existing is not None:
            existing.value_type = value_type
            existing.value = value
            existing.raw_value = raw_value
            if res_id is not None:
                existing.res_id = res_id
            return existing
        attr = AxmlAttribute(
            ns_uri=ns_uri,
            name=name,
            value_type=value_type,
            value=value,
            raw_value=raw_value,
            res_id=res_id,
        )
        self.attributes.append(attr)
        return attr

    def remove_attr(self, name: str, ns_uri: Optional[str] = ANDROID_NS) -> bool:
        before = len(self.attributes)
        self.attributes = [a for a in self.attributes if not (a.name == name and a.ns_uri == ns_uri)]
        return len(self.attributes) != before

    def find_children(self, tag: str) -> list[AxmlElement]:
        return [c for c in self.children if isinstance(c, AxmlElement) and c.tag == tag]

    def find_first_child(self, tag: str) -> Optional[AxmlElement]:
        for c in self.children:
            if isinstance(c, AxmlElement) and c.tag == tag:
                return c
        return None


@dataclass
class AxmlCdata:
    text: str
    line_number: int = 1
    typed_size: int = 8
    typed_res0: int = 0
    typed_type: int = TYPE_NULL
    typed_data: int = 0


@dataclass
class AxmlDocument:
    root: AxmlElement
    utf8: bool = True
    leading_namespaces: list[AxmlNamespace] = field(default_factory=list)


def _decode_utf8_len(buf: bytes, pos: int) -> tuple[int, int]:
    if pos >= len(buf):
        raise AxmlError("Truncated UTF-8 string length in string pool")
    b0 = buf[pos]
    pos += 1
    if b0 & 0x80:
        if pos >= len(buf):
            raise AxmlError("Truncated 2-byte UTF-8 string length in string pool")
        b1 = buf[pos]
        pos += 1
        return ((b0 & 0x7F) << 8) | b1, pos
    return b0, pos


def _encode_utf8_len(length: int) -> bytes:
    if length < 0 or length > 0x7FFF:
        raise AxmlError(f"UTF-8 string length out of range for AXML: {length}")
    if length >= 0x80:
        return bytes([0x80 | ((length >> 8) & 0x7F), length & 0xFF])
    return bytes([length])


def _decode_utf16_len(buf: bytes, pos: int) -> tuple[int, int]:
    if pos + 2 > len(buf):
        raise AxmlError("Truncated UTF-16 string length in string pool")
    (w0,) = struct.unpack_from("<H", buf, pos)
    pos += 2
    if w0 & 0x8000:
        if pos + 2 > len(buf):
            raise AxmlError("Truncated 2-word UTF-16 string length in string pool")
        (w1,) = struct.unpack_from("<H", buf, pos)
        pos += 2
        return ((w0 & 0x7FFF) << 16) | w1, pos
    return w0, pos


def _encode_utf16_len(length: int) -> bytes:
    if length < 0 or length > 0x7FFFFFFF:
        raise AxmlError(f"UTF-16 string length out of range for AXML: {length}")
    if length >= 0x8000:
        return struct.pack("<HH", 0x8000 | ((length >> 16) & 0x7FFF), length & 0xFFFF)
    return struct.pack("<H", length)


def _parse_string_pool(data: bytes, offset: int, chunk_size: int) -> tuple[list[str], bool]:
    if chunk_size < 28 or offset + chunk_size > len(data):
        raise AxmlError("Invalid StringPool chunk bounds")
    (
        _ctype,
        header_size,
        _csize,
        string_count,
        style_count,
        flags,
        strings_start,
        _styles_start,
    ) = struct.unpack_from("<HHIIIIII", data, offset)
    if header_size < 28:
        raise AxmlError(f"Invalid StringPool header size: {header_size}")
    if style_count != 0:
        raise AxmlError(f"Styled StringPools (style_count={style_count}) are not supported")

    offsets_base = offset + header_size
    if offsets_base + 4 * string_count > offset + chunk_size:
        raise AxmlError("StringPool offset table exceeds chunk bounds")

    is_utf8 = bool(flags & UTF8_FLAG)
    strings_base = offset + strings_start
    if strings_base > offset + chunk_size:
        raise AxmlError("StringPool strings_start exceeds chunk bounds")

    chunk_end = offset + chunk_size
    strings: list[str] = []
    for i in range(string_count):
        (rel,) = struct.unpack_from("<I", data, offsets_base + 4 * i)
        pos = strings_base + rel
        if pos >= chunk_end:
            raise AxmlError(f"StringPool entry {i} starts past chunk end")
        if is_utf8:
            _u16_len, pos = _decode_utf8_len(data, pos)
            u8_len, pos = _decode_utf8_len(data, pos)
            if pos + u8_len > chunk_end:
                raise AxmlError(f"UTF-8 string {i} exceeds chunk end")
            s = data[pos : pos + u8_len].decode("utf-8", errors="surrogatepass")
        else:
            u16_len, pos = _decode_utf16_len(data, pos)
            byte_len = u16_len * 2
            if pos + byte_len > chunk_end:
                raise AxmlError(f"UTF-16 string {i} exceeds chunk end")
            s = data[pos : pos + byte_len].decode("utf-16-le", errors="surrogatepass")
        strings.append(s)
    return strings, is_utf8


def _str_or_none(strings: list[str], idx: int) -> Optional[str]:
    if idx == NO_INDEX:
        return None
    if idx >= len(strings):
        raise AxmlError(f"String index {idx} out of bounds (pool size {len(strings)})")
    return strings[idx]


def parse_axml(data: bytes) -> AxmlDocument:
    """Parse compiled Android binary XML bytes into an AxmlDocument AST."""
    if len(data) < 8:
        raise AxmlError("AXML buffer shorter than 8-byte header")
    res_type, header_size, file_size = struct.unpack_from("<HHI", data, 0)
    if res_type != RES_XML_TYPE:
        raise AxmlError(f"Unexpected root chunk type 0x{res_type:04x} (expected 0x0003)")
    if header_size < 8 or file_size > len(data) or file_size < header_size:
        raise AxmlError(
            f"Invalid AXML header sizes: header={header_size}, file_size={file_size}, actual={len(data)}"
        )

    pos = header_size
    strings: list[str] = []
    is_utf8 = True
    resource_map: list[int] = []
    pending_ns: list[AxmlNamespace] = []
    leading_ns: list[AxmlNamespace] = []
    stack: list[AxmlElement] = []
    root: Optional[AxmlElement] = None

    while pos < file_size:
        if pos + 8 > file_size:
            raise AxmlError(f"Truncated chunk header at offset {pos}")
        ctype, chdr_size, csize = struct.unpack_from("<HHI", data, pos)
        if csize < 8 or pos + csize > file_size:
            raise AxmlError(f"Invalid chunk 0x{ctype:04x} size {csize} at offset {pos}")

        if ctype == RES_STRING_POOL_TYPE:
            strings, is_utf8 = _parse_string_pool(data, pos, csize)
        elif ctype == RES_XML_RESOURCE_MAP_TYPE:
            body_len = csize - chdr_size
            if body_len < 0 or body_len % 4 != 0:
                raise AxmlError(f"Invalid resource map body size: {body_len}")
            count = body_len // 4
            resource_map = list(struct.unpack_from(f"<{count}I", data, pos + chdr_size))
        elif ctype == RES_XML_START_NAMESPACE_TYPE:
            if csize < 24:
                raise AxmlError("Truncated START_NAMESPACE chunk")
            line_no, _comment, prefix_idx, uri_idx = struct.unpack_from("<IIII", data, pos + 8)
            ns = AxmlNamespace(
                prefix=_str_or_none(strings, prefix_idx) or "",
                uri=_str_or_none(strings, uri_idx) or "",
                line_number=line_no,
            )
            pending_ns.append(ns)
        elif ctype == RES_XML_END_NAMESPACE_TYPE:
            if csize < 24:
                raise AxmlError("Truncated END_NAMESPACE chunk")
        elif ctype == RES_XML_START_ELEMENT_TYPE:
            if csize < 36:
                raise AxmlError("Truncated START_ELEMENT chunk")
            (
                line_no,
                comment_idx,
                ns_idx,
                name_idx,
                attr_start,
                attr_size,
                attr_count,
                id_index,
                class_index,
                style_index,
            ) = struct.unpack_from("<IIIIHHHHHH", data, pos + 8)
            if attr_size < 20:
                raise AxmlError(f"Invalid attribute size {attr_size}")
            attrs_base = pos + 16 + attr_start
            if attrs_base + attr_count * attr_size > pos + csize:
                raise AxmlError("Attribute array exceeds START_ELEMENT chunk bounds")

            elem_ns = _str_or_none(strings, ns_idx)
            elem_tag = _str_or_none(strings, name_idx)
            if elem_tag is None:
                raise AxmlError("START_ELEMENT has null tag name")

            attrs: list[AxmlAttribute] = []
            for ai in range(attr_count):
                apos = attrs_base + ai * attr_size
                a_ns_idx, a_name_idx, a_raw_idx, _t_size, _t_res0, a_type, a_data = (
                    struct.unpack_from("<IIIHBBI", data, apos)
                )
                a_ns = _str_or_none(strings, a_ns_idx)
                a_name = _str_or_none(strings, a_name_idx)
                if a_name is None:
                    raise AxmlError(f"Attribute {ai} on <{elem_tag}> has null name")
                res_id = resource_map[a_name_idx] if a_name_idx < len(resource_map) else None
                raw_val = _str_or_none(strings, a_raw_idx)
                val: Any = _str_or_none(strings, a_data) if a_type == TYPE_STRING else a_data
                attrs.append(
                    AxmlAttribute(
                        ns_uri=a_ns,
                        name=a_name,
                        value_type=a_type,
                        value=val,
                        raw_value=raw_val,
                        res_id=res_id,
                    )
                )

            id_ref = (attrs[id_index - 1].ns_uri, attrs[id_index - 1].name) if 1 <= id_index <= len(attrs) else None
            cls_ref = (
                (attrs[class_index - 1].ns_uri, attrs[class_index - 1].name)
                if 1 <= class_index <= len(attrs)
                else None
            )
            sty_ref = (
                (attrs[style_index - 1].ns_uri, attrs[style_index - 1].name)
                if 1 <= style_index <= len(attrs)
                else None
            )

            elem = AxmlElement(
                tag=elem_tag,
                ns_uri=elem_ns,
                attributes=attrs,
                start_namespaces=pending_ns,
                line_number=line_no,
                comment=_str_or_none(strings, comment_idx),
                id_attr_name=id_ref,
                class_attr_name=cls_ref,
                style_attr_name=sty_ref,
            )
            pending_ns = []
            if not stack:
                if root is not None:
                    raise AxmlError("Multiple root elements in AXML")
                root = elem
                leading_ns = list(elem.start_namespaces)
                elem.start_namespaces = []
            else:
                stack[-1].children.append(elem)
            stack.append(elem)
        elif ctype == RES_XML_END_ELEMENT_TYPE:
            if csize < 24:
                raise AxmlError("Truncated END_ELEMENT chunk")
            line_no, _comment_idx, _ns_idx, _name_idx = struct.unpack_from("<IIII", data, pos + 8)
            if not stack:
                raise AxmlError("Unmatched END_ELEMENT chunk")
            closed = stack.pop()
            closed.end_line_number = line_no
        elif ctype == RES_XML_CDATA_TYPE:
            if csize < 28:
                raise AxmlError("Truncated CDATA chunk")
            line_no, _comment_idx, data_idx, t_size, t_res0, t_type, t_data = struct.unpack_from(
                "<IIIHBBI", data, pos + 8
            )
            if stack:
                stack[-1].children.append(
                    AxmlCdata(
                        text=_str_or_none(strings, data_idx) or "",
                        line_number=line_no,
                        typed_size=t_size,
                        typed_res0=t_res0,
                        typed_type=t_type,
                        typed_data=t_data,
                    )
                )
        # Unknown optional chunks are skipped cleanly per AXML spec.
        pos += csize

    if root is None:
        raise AxmlError("AXML contains no root element")
    if stack:
        raise AxmlError(f"Unclosed element <{stack[-1].tag}> at end of AXML")
    return AxmlDocument(root=root, utf8=is_utf8, leading_namespaces=leading_ns)


class _StringTableBuilder:
    """Builds canonical StringPool + ResourceMap tables.

    Resource-ID strings occupy indices [0..len(res_entries)-1] in ascending res_id
    order so Android's binary search in ResXMLTree works reliably.
    """

    def __init__(self) -> None:
        self._res_entries: dict[tuple[str, int], int] = {}
        self._plain_entries: set[str] = set()
        self.strings: list[str] = []
        self.resource_map: list[int] = []
        self._res_index: dict[tuple[str, int], int] = {}
        self._plain_index: dict[str, int] = {}

    def register_res(self, name: str, res_id: int) -> None:
        key = (name, res_id & 0xFFFFFFFF)
        self._res_entries[key] = res_id & 0xFFFFFFFF

    def register_plain(self, text: Optional[str]) -> None:
        if text is not None:
            self._plain_entries.add(text)

    def collect_element(self, elem: AxmlElement) -> None:
        for ns in elem.start_namespaces:
            self.register_plain(ns.prefix)
            self.register_plain(ns.uri)
        self.register_plain(elem.ns_uri)
        self.register_plain(elem.tag)
        self.register_plain(elem.comment)
        for attr in elem.attributes:
            self.register_plain(attr.ns_uri)
            if attr.res_id is not None:
                self.register_res(attr.name, attr.res_id)
            else:
                self.register_plain(attr.name)
            if attr.raw_value is not None:
                self.register_plain(attr.raw_value)
            if attr.value_type == TYPE_STRING and isinstance(attr.value, str):
                self.register_plain(attr.value)
        for child in elem.children:
            if isinstance(child, AxmlElement):
                self.collect_element(child)
            else:
                self.register_plain(child.text)

    def finalize(self) -> None:
        sorted_res = sorted(self._res_entries.keys(), key=lambda pair: (pair[1], pair[0]))
        for idx, (name, res_id) in enumerate(sorted_res):
            self.strings.append(name)
            self.resource_map.append(res_id)
            self._res_index[(name, res_id)] = idx

        # Reuse resource-pool index only for plain strings? Keep distinct so res IDs stay unambiguous.
        plain_sorted = sorted(self._plain_entries)
        base = len(self.strings)
        for offset, text in enumerate(plain_sorted):
            if text in self._plain_index:
                continue
            self._plain_index[text] = base + offset
            self.strings.append(text)

    def res_idx(self, name: str, res_id: int) -> int:
        return self._res_index[(name, res_id & 0xFFFFFFFF)]

    def plain_idx(self, text: Optional[str]) -> int:
        if text is None:
            return NO_INDEX
        return self._plain_index[text]


def _encode_string_pool(strings: list[str], utf8: bool) -> bytes:
    offsets: list[int] = []
    blob = bytearray()
    for s in strings:
        offsets.append(len(blob))
        if utf8:
            u16_units = len(s.encode("utf-16-le", errors="surrogatepass")) // 2
            encoded = s.encode("utf-8", errors="surrogatepass")
            blob.extend(_encode_utf8_len(u16_units))
            blob.extend(_encode_utf8_len(len(encoded)))
            blob.extend(encoded)
            blob.append(0)
        else:
            raw = s.encode("utf-16-le", errors="surrogatepass")
            u16_units = len(raw) // 2
            blob.extend(_encode_utf16_len(u16_units))
            blob.extend(raw)
            blob.extend(b"\x00\x00")

    while len(blob) % 4 != 0:
        blob.append(0)

    header_size = 28
    strings_start = header_size + 4 * len(strings)
    chunk_size = strings_start + len(blob)
    flags = UTF8_FLAG if utf8 else 0

    out = bytearray()
    out.extend(
        struct.pack(
            "<HHIIIIII",
            RES_STRING_POOL_TYPE,
            header_size,
            chunk_size,
            len(strings),
            0,
            flags,
            strings_start if strings else 0,
            0,
        )
    )
    for off in offsets:
        out.extend(struct.pack("<I", off))
    out.extend(blob)
    return bytes(out)


def _encode_resource_map(res_map: list[int]) -> bytes:
    chunk_size = 8 + 4 * len(res_map)
    out = bytearray(struct.pack("<HHI", RES_XML_RESOURCE_MAP_TYPE, 8, chunk_size))
    for rid in res_map:
        out.extend(struct.pack("<I", rid & 0xFFFFFFFF))
    return bytes(out)


def _encode_ns(chunk_type: int, ns: AxmlNamespace, tbl: _StringTableBuilder) -> bytes:
    return struct.pack(
        "<HHIIIII",
        chunk_type,
        16,
        24,
        ns.line_number,
        NO_INDEX,
        tbl.plain_idx(ns.prefix),
        tbl.plain_idx(ns.uri),
    )


def _encode_element(elem: AxmlElement, tbl: _StringTableBuilder, out: bytearray) -> None:
    for ns in elem.start_namespaces:
        out.extend(_encode_ns(RES_XML_START_NAMESPACE_TYPE, ns, tbl))

    # Android expects attributes with resource IDs first, sorted ascending by resource ID.
    ordered_attrs = sorted(
        elem.attributes,
        key=lambda a: (0, a.res_id, a.name) if a.res_id is not None else (1, 0, a.name),
    )

    id_index = 0
    class_index = 0
    style_index = 0
    for i, a in enumerate(ordered_attrs, start=1):
        key = (a.ns_uri, a.name)
        if elem.id_attr_name == key:
            id_index = i
        if elem.class_attr_name == key:
            class_index = i
        if elem.style_attr_name == key:
            style_index = i

    attr_bytes = bytearray()
    for a in ordered_attrs:
        name_i = tbl.res_idx(a.name, a.res_id) if a.res_id is not None else tbl.plain_idx(a.name)
        ns_i = tbl.plain_idx(a.ns_uri)
        raw_i = tbl.plain_idx(a.raw_value)
        if a.value_type == TYPE_STRING:
            data_i = tbl.plain_idx(str(a.value))
        else:
            data_i = int(a.value) & 0xFFFFFFFF
        attr_bytes.extend(struct.pack("<IIIHBBI", ns_i, name_i, raw_i, 8, 0, a.value_type, data_i))

    chunk_size = 36 + len(attr_bytes)
    out.extend(
        struct.pack(
            "<HHIIIIIHHHHHH",
            RES_XML_START_ELEMENT_TYPE,
            16,
            chunk_size,
            elem.line_number,
            tbl.plain_idx(elem.comment),
            tbl.plain_idx(elem.ns_uri),
            tbl.plain_idx(elem.tag),
            20,
            20,
            len(ordered_attrs),
            id_index,
            class_index,
            style_index,
        )
    )
    out.extend(attr_bytes)

    for child in elem.children:
        if isinstance(child, AxmlElement):
            _encode_element(child, tbl, out)
        else:
            out.extend(
                struct.pack(
                    "<HHIIIIHBBI",
                    RES_XML_CDATA_TYPE,
                    16,
                    28,
                    child.line_number,
                    NO_INDEX,
                    tbl.plain_idx(child.text),
                    child.typed_size,
                    child.typed_res0,
                    child.typed_type,
                    child.typed_data & 0xFFFFFFFF,
                )
            )

    out.extend(
        struct.pack(
            "<HHIIIII",
            RES_XML_END_ELEMENT_TYPE,
            16,
            24,
            elem.end_line_number,
            NO_INDEX,
            tbl.plain_idx(elem.ns_uri),
            tbl.plain_idx(elem.tag),
        )
    )

    for ns in reversed(elem.start_namespaces):
        out.extend(_encode_ns(RES_XML_END_NAMESPACE_TYPE, ns, tbl))


def encode_axml(doc: AxmlDocument) -> bytes:
    """Serialize an AxmlDocument AST back into Android binary XML bytes."""
    tbl = _StringTableBuilder()
    leading = doc.leading_namespaces
    if not leading:
        # Ensure android namespace is declared if any element uses ANDROID_NS.
        leading = [AxmlNamespace(prefix="android", uri=ANDROID_NS, line_number=1)]
    for ns in leading:
        tbl.register_plain(ns.prefix)
        tbl.register_plain(ns.uri)
    tbl.collect_element(doc.root)
    tbl.finalize()

    body = bytearray()
    body.extend(_encode_string_pool(tbl.strings, utf8=doc.utf8))
    if tbl.resource_map:
        body.extend(_encode_resource_map(tbl.resource_map))
    for ns in leading:
        body.extend(_encode_ns(RES_XML_START_NAMESPACE_TYPE, ns, tbl))
    _encode_element(doc.root, tbl, body)
    for ns in reversed(leading):
        body.extend(_encode_ns(RES_XML_END_NAMESPACE_TYPE, ns, tbl))

    header = struct.pack("<HHI", RES_XML_TYPE, 8, 8 + len(body))
    return header + bytes(body)


def find_launcher_activity(doc: AxmlDocument) -> Optional[AxmlElement]:
    """Return the first <activity> or <activity-alias> carrying MAIN + LAUNCHER."""
    app = doc.root.find_first_child("application")
    if app is None:
        return None
    for child in app.children:
        if not isinstance(child, AxmlElement) or child.tag not in ("activity", "activity-alias"):
            continue
        for flt in child.find_children("intent-filter"):
            has_main = any(
                a.get_attr("name") is not None
                and a.get_attr("name").as_str() == "android.intent.action.MAIN"
                for a in flt.find_children("action")
            )
            has_launcher = any(
                c.get_attr("name") is not None
                and c.get_attr("name").as_str() == "android.intent.category.LAUNCHER"
                for c in flt.find_children("category")
            )
            if has_main and has_launcher:
                return child
    return None


def summarize_manifest(doc: AxmlDocument) -> dict[str, Any]:
    """Extract structured Chromebook-relevant metadata from a parsed AndroidManifest.xml."""
    root = doc.root
    pkg_attr = root.get_attr("package", ns_uri=None)
    vc_attr = root.get_attr("versionCode")
    vn_attr = root.get_attr("versionName")
    req_splits = root.get_attr("requiredSplitTypes")
    split_types = root.get_attr("splitTypes")

    uses_sdk = root.find_first_child("uses-sdk")
    min_sdk = uses_sdk.get_attr("minSdkVersion").as_signed_int() if uses_sdk and uses_sdk.get_attr("minSdkVersion") else None
    target_sdk = uses_sdk.get_attr("targetSdkVersion").as_signed_int() if uses_sdk and uses_sdk.get_attr("targetSdkVersion") else None

    features: list[dict[str, Any]] = []
    for feat in root.find_children("uses-feature"):
        name_a = feat.get_attr("name")
        gles_a = feat.get_attr("glEsVersion")
        req_a = feat.get_attr("required")
        features.append(
            {
                "name": name_a.as_str() if name_a else None,
                "glEsVersion": gles_a.display_value() if gles_a else None,
                "required": req_a.as_bool() if req_a else True,
            }
        )

    permissions = [
        p.get_attr("name").as_str()
        for p in root.find_children("uses-permission")
        if p.get_attr("name") is not None
    ]

    app = root.find_first_child("application")
    app_info: dict[str, Any] = {}
    providers: list[dict[str, Any]] = []
    if app is not None:
        for key in ("name", "extractNativeLibs", "resizeableActivity", "isGame", "appCategory", "debuggable", "appComponentFactory"):
            a = app.get_attr(key)
            if a is not None:
                app_info[key] = a.display_value()
        for prov in app.find_children("provider"):
            providers.append(
                {
                    "name": prov.get_attr("name").as_str() if prov.get_attr("name") else None,
                    "authorities": prov.get_attr("authorities").as_str() if prov.get_attr("authorities") else None,
                    "exported": prov.get_attr("exported").as_bool() if prov.get_attr("exported") else None,
                }
            )

    launcher = find_launcher_activity(doc)
    launcher_info: Optional[dict[str, Any]] = None
    if launcher is not None:
        ori = launcher.get_attr("screenOrientation")
        resz = launcher.get_attr("resizeableActivity")
        cfg = launcher.get_attr("configChanges")
        launcher_info = {
            "tag": launcher.tag,
            "name": launcher.get_attr("name").as_str() if launcher.get_attr("name") else None,
            "screenOrientation": ori.as_signed_int() if ori else None,
            "resizeableActivity": resz.as_bool() if resz else None,
            "configChanges": cfg.display_value() if cfg else None,
        }

    return {
        "package": pkg_attr.as_str() if pkg_attr else None,
        "versionCode": vc_attr.as_signed_int() if vc_attr else None,
        "versionName": vn_attr.as_str() if vn_attr else None,
        "minSdkVersion": min_sdk,
        "targetSdkVersion": target_sdk,
        "requiredSplitTypes": req_splits.as_str() if req_splits else None,
        "splitTypes": split_types.as_str() if split_types else None,
        "application": app_info,
        "launcher": launcher_info,
        "uses_features": features,
        "uses_permissions": permissions,
        "providers": providers,
    }


def apply_chromebook_patches(
    doc: AxmlDocument,
    *,
    orientation: str = "sensorLandscape",
    strip_split_attrs: bool = True,
    relax_features: bool = True,
    enable_resizeable: bool = True,
    mark_as_game: bool = True,
    patch_config_changes: bool = True,
    force_extract_native_libs: Optional[bool] = None,
    package_name_override: Optional[str] = None,
    inject_bridge_provider: bool = False,
    bridge_provider_class: str = "com.gr26p.inputbridge.Gr26pInitProvider",
    bridge_init_order: int = 100,
) -> list[str]:
    """Mutate an AxmlDocument for Chromebook compatibility and optional input-bridge init.

    Returns a human-readable list of every modification actually applied.
    """
    changes: list[str] = []
    root = doc.root

    if package_name_override:
        old_pkg_attr = root.get_attr("package", ns_uri=None)
        old_pkg = old_pkg_attr.as_str() if old_pkg_attr else None
        if old_pkg != package_name_override:
            root.set_attr("package", TYPE_STRING, package_name_override, ns_uri=None)
            changes.append(f"manifest/@package: {old_pkg!r} -> {package_name_override!r}")

    if strip_split_attrs:
        for split_attr in ("requiredSplitTypes", "splitTypes"):
            if root.remove_attr(split_attr, ns_uri=ANDROID_NS):
                changes.append(f"removed manifest/@android:{split_attr}")
        for bare in ("requiredSplitTypes", "splitTypes"):
            if root.remove_attr(bare, ns_uri=None):
                changes.append(f"removed manifest/@{bare}")

    if relax_features:
        optional_set = set(OPTIONAL_CHROMEBOOK_FEATURES)
        for feat in root.find_children("uses-feature"):
            name_a = feat.get_attr("name")
            feat_name = name_a.as_str() if name_a else None
            if feat_name and feat_name in optional_set:
                req_a = feat.get_attr("required")
                if req_a is None or req_a.as_bool() is not False:
                    feat.set_attr("required", TYPE_INT_BOOLEAN, False)
                    changes.append(f"uses-feature[{feat_name}]/@android:required -> false")

        # Declare touchscreen optional if manifest didn't mention it, so Play/ARCVM treats PC input as valid.
        has_touch = any(
            (f.get_attr("name") is not None and f.get_attr("name").as_str() == "android.hardware.touchscreen")
            for f in root.find_children("uses-feature")
        )
        if not has_touch:
            ts = AxmlElement(tag="uses-feature")
            ts.set_attr("name", TYPE_STRING, "android.hardware.touchscreen")
            ts.set_attr("required", TYPE_INT_BOOLEAN, False)
            root.children.append(ts)
            changes.append("added uses-feature[android.hardware.touchscreen] android:required=false")

    app = root.find_first_child("application")
    if app is None:
        raise AxmlError("AndroidManifest.xml has no <application> element")

    if enable_resizeable:
        app.set_attr("resizeableActivity", TYPE_INT_BOOLEAN, True)
        changes.append("application/@android:resizeableActivity -> true")

    if mark_as_game:
        app.set_attr("isGame", TYPE_INT_BOOLEAN, True)
        app.set_attr("appCategory", TYPE_INT_DEC, 0)
        changes.append("application/@android:isGame -> true, android:appCategory -> 0 (game)")

    if force_extract_native_libs is not None:
        app.set_attr("extractNativeLibs", TYPE_INT_BOOLEAN, force_extract_native_libs)
        changes.append(f"application/@android:extractNativeLibs -> {str(force_extract_native_libs).lower()}")

    launcher = find_launcher_activity(doc)
    if launcher is not None:
        lname = launcher.get_attr("name").as_str() if launcher.get_attr("name") else "<unnamed>"
        if orientation:
            if orientation not in SCREEN_ORIENTATION_VALUES:
                raise AxmlError(f"Unknown screenOrientation value: {orientation}")
            ori_val = SCREEN_ORIENTATION_VALUES[orientation]
            launcher.set_attr("screenOrientation", TYPE_INT_DEC, ori_val)
            changes.append(f"{launcher.tag}[{lname}]/@android:screenOrientation -> {orientation} ({ori_val})")
        if enable_resizeable:
            launcher.set_attr("resizeableActivity", TYPE_INT_BOOLEAN, True)
            changes.append(f"{launcher.tag}[{lname}]/@android:resizeableActivity -> true")
        if patch_config_changes:
            existing_cfg = launcher.get_attr("configChanges")
            old_val = existing_cfg.as_int() if existing_cfg else 0
            new_val = (old_val or 0) | CHROMEBOOK_CONFIG_CHANGES_MASK
            if new_val != old_val:
                launcher.set_attr("configChanges", TYPE_INT_HEX, new_val)
                changes.append(
                    f"{launcher.tag}[{lname}]/@android:configChanges: 0x{(old_val or 0):x} -> 0x{new_val:x}"
                )

    if inject_bridge_provider:
        pkg_attr = root.get_attr("package", ns_uri=None)
        pkg = pkg_attr.as_str() if pkg_attr else None
        if not pkg:
            raise AxmlError("Cannot inject ContentProvider without manifest package attribute")
        authority = f"{pkg}.gr26p.init"
        existing_prov = None
        for prov in app.find_children("provider"):
            n_attr = prov.get_attr("name")
            if n_attr and n_attr.as_str() == bridge_provider_class:
                existing_prov = prov
                break
        if existing_prov is None:
            prov_elem = AxmlElement(tag="provider")
            prov_elem.set_attr("name", TYPE_STRING, bridge_provider_class)
            prov_elem.set_attr("authorities", TYPE_STRING, authority)
            prov_elem.set_attr("exported", TYPE_INT_BOOLEAN, False)
            prov_elem.set_attr("initOrder", TYPE_INT_DEC, bridge_init_order)
            app.children.append(prov_elem)
            changes.append(f"added provider[{bridge_provider_class}] authorities={authority} exported=false")
        else:
            existing_prov.set_attr("authorities", TYPE_STRING, authority)
            existing_prov.set_attr("exported", TYPE_INT_BOOLEAN, False)
            existing_prov.set_attr("initOrder", TYPE_INT_DEC, bridge_init_order)
            changes.append(f"updated provider[{bridge_provider_class}] authorities={authority} exported=false")

    return changes


def render_xml_preview(elem: AxmlElement, indent: int = 0) -> str:
    """Render a human-readable XML preview of a parsed AxmlElement tree."""
    pad = "  " * indent
    parts = [f"<{elem.tag}"]
    for a in elem.attributes:
        prefix = "android:" if a.ns_uri == ANDROID_NS else (f"{a.ns_uri}:" if a.ns_uri else "")
        parts.append(f' {prefix}{a.name}="{a.display_value()}"')
    if not elem.children:
        return pad + "".join(parts) + " />"
    lines = [pad + "".join(parts) + ">"]
    for child in elem.children:
        if isinstance(child, AxmlElement):
            lines.append(render_xml_preview(child, indent + 1))
        else:
            lines.append(f"{pad}  {child.text}")
    lines.append(f"{pad}</{elem.tag}>")
    return "\n".join(lines)
