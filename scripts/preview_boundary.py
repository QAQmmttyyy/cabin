"""Pad a real image to an exact byte count with valid PNG private chunks or JPEG comments."""
import pathlib
import signal
import sys
import zlib


def padded(image, size):
    remaining = size - len(image)
    if image.startswith(b'\x89PNG'):
        chunk = b'caBn' + bytes(remaining - 12)
        extra = (len(chunk) - 4).to_bytes(4, 'big') + chunk + zlib.crc32(chunk).to_bytes(4, 'big')
        return image[:-12] + extra + image[-12:]
    assert image.startswith(b'\xff\xd8')
    comments = bytearray()
    while remaining:
        n = min(60000, remaining - 4) if remaining > 60000 else remaining
        comments.extend(b'\xff\xfe' + (n - 2).to_bytes(2, 'big') + bytes(n - 4))
        remaining -= n
    return image[:2] + comments + image[2:]


if __name__ == '__main__':
    signal.alarm(5)
    path = pathlib.Path(sys.argv[1])
    size = int(sys.argv[2])
    data = padded(path.read_bytes(), size)
    assert len(data) == size
    path.write_bytes(data)
    sys.exit(0)
