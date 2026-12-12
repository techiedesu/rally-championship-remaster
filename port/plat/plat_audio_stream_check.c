#include "plat.h"
#include "plat_audio_ma.h"

#include <stdarg.h>
#include <stdio.h>

#define FRAMES 480u
#define TRACK_BLOCKS 300u

void plat_log(const char *fmt, ...)
{
    va_list args;
    va_start(args, fmt);
    vfprintf(stderr, fmt, args);
    va_end(args);
}

static int write_track(const char *path)
{
    const unsigned char header[] = {
        'R', 'I', 'F', 'F', 0x24, 0x65, 0x04, 0x00, 'W', 'A', 'V', 'E',
        'f', 'm', 't', ' ', 16, 0, 0, 0, 1, 0, 1, 0,
        0x80, 0xbb, 0, 0, 0, 0x77, 1, 0, 2, 0, 16, 0,
        'd', 'a', 't', 'a', 0, 0x65, 0x04, 0,
    };
    unsigned char block[FRAMES * 2u];
    FILE *f = fopen(path, "wb");
    if (!f) return 0;
    for (unsigned i = 0; i < FRAMES; ++i) {
        block[2u * i] = 0;
        block[2u * i + 1u] = (i / 24u) % 2u ? 0x20 : 0xe0;
    }
    int ok = fwrite(header, 1, sizeof header, f) == sizeof header;
    for (unsigned i = 0; ok && i < TRACK_BLOCKS; ++i)
        ok = fwrite(block, 1, sizeof block, f) == sizeof block;
    return fclose(f) == 0 && ok;
}

static int check_stream(void)
{
    float pcm[FRAMES * 2u];
    for (unsigned i = 0; i < 2u * TRACK_BLOCKS; ++i) {
        plat_audio_ma_render(pcm, FRAMES);
        unsigned audible = 0;
        for (unsigned sample = 0; sample < FRAMES * 2u; ++sample)
            if (pcm[sample] > 0.04f || pcm[sample] < -0.04f) ++audible;
        if (audible < FRAMES) {
            fprintf(stderr, "Music lost signal at %u ms (%u audible samples)\n", i * 10u, audible);
            return 0;
        }
    }
    return 1;
}

int main(void)
{
    const char *path = "audio-stream-check.wav";
    int ok = write_track(path) && plat_audio_ma_init(48000, 2) == 0;
    if (ok) {
        ok = plat_audio_music_play(path, 1) == 0 && check_stream();
        plat_audio_ma_shutdown();
    }
    remove(path);
    return ok ? 0 : 1;
}
