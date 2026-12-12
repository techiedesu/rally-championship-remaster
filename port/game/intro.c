#include "intro.h"
#include "plat.h"
#include "vfs.h"

#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define PL_MPEG_IMPLEMENTATION
#include "pl_mpeg.h"

enum { INTRO_DONE, INTRO_SKIP, INTRO_QUIT };

static int intro_input(void)
{
    plat_pad pad;

    plat_input_poll();
    if (plat_quit_requested()) return INTRO_QUIT;
    if (plat_input_key(40) || plat_input_key(88) || plat_input_key(44) || plat_input_key(41))
        return INTRO_SKIP;
    if (plat_pad_read(&pad) && (pad.buttons & (PLAT_PAD_A | PLAT_PAD_B | PLAT_PAD_START | PLAT_PAD_BACK)))
        return INTRO_SKIP;
    return INTRO_DONE;
}

static plat_sample load_audio(const char *path, int *result)
{
    plm_t *movie = plm_create_with_filename(path);
    plm_samples_t *frame;
    int16_t *pcm = NULL;
    size_t n = 0, cap = 0;
    plat_sample sample = PLAT_SAMPLE_NONE;
    int rate;
#ifdef __EMSCRIPTEN__
    unsigned batches = 0;
#endif

    if (!movie) return sample;
    plm_set_video_enabled(movie, 0);
    rate = plm_get_samplerate(movie);
    if (rate <= 0) goto out;
    while ((frame = plm_decode_audio(movie)) != NULL) {
        size_t count = (size_t)frame->count * 2, i;
        if ((*result = intro_input()) != INTRO_DONE) goto out;
#ifdef __EMSCRIPTEN__
        if ((++batches & 7u) == 0) plat_sleep_ms(0);
#endif
        if (count > UINT_MAX / sizeof *pcm - n) goto out;
        if (n + count > cap) {
            size_t next = n + count + cap / 2;
            if (next > UINT_MAX / sizeof *pcm) next = UINT_MAX / sizeof *pcm;
            int16_t *p = realloc(pcm, next * sizeof *pcm);
            if (!p) goto out;
            pcm = p;
            cap = next;
        }
        for (i = 0; i < count; i++) {
            float v = frame->interleaved[i] * 32768.0f;
            pcm[n++] = v >= 32767.0f ? 32767 : v <= -32768.0f ? -32768 : (int16_t)v;
        }
    }
    if (n) sample = plat_audio_sample_load(pcm, (unsigned)(n * sizeof *pcm), (unsigned)rate, 2, 16);
out:
    free(pcm);
    plm_destroy(movie);
    return sample;
}

static void draw_video(plat_tex tex, int w, int h, int source_w, int source_h)
{
    float u = 0.0f, v = 0.0f;
#ifdef __EMSCRIPTEN__
    plat_video_sync_size(&w, &h);
    {
        float frame_aspect = (float)w / (float)h;
        float video_aspect = (float)source_w / (float)source_h;
        if (frame_aspect > video_aspect)
            v = (1.0f - video_aspect / frame_aspect) * 0.5f;
        else
            u = (1.0f - frame_aspect / video_aspect) * 0.5f;
    }
#else
    (void)source_w; (void)source_h;
#endif
    plat_vertex quad[4] = {
        { 0, 0, 0, 1, 0xffffffffu, 0, u, v },
        { w, 0, 0, 1, 0xffffffffu, 0, 1.0f - u, v },
        { w, h, 0, 1, 0xffffffffu, 0, 1.0f - u, 1.0f - v },
        { 0, h, 0, 1, 0xffffffffu, 0, u, 1.0f - v }
    };
    plat_video_frame_begin();
    plat_gfx_set_state(PLAT_RS_ZTEST, 0);
    plat_gfx_set_state(PLAT_RS_ZWRITE, 0);
    plat_gfx_set_state(PLAT_RS_BLEND, 0);
    plat_gfx_set_state(PLAT_RS_FOGENABLE, 0);
    plat_gfx_set_state(PLAT_RS_ALPHATEST, 0);
    plat_gfx_set_state(PLAT_RS_TEXBLEND, 2);
    plat_gfx_set_state(PLAT_RS_TEXADDRESS, 3);
    plat_gfx_set_state(PLAT_RS_TEXMAG, 2);
    plat_gfx_set_state(PLAT_RS_TEXMIN, 2);
    plat_gfx_tex_bind(tex);
    plat_gfx_draw(PLAT_PRIM_TRIANGLE_FAN, quad, 4);
    plat_video_present();
}

static int wait_frame(uint64_t deadline)
{
    for (;;) {
        int result = intro_input();
        uint64_t now;
        if (result != INTRO_DONE) return result;
        now = plat_time_us();
        if (now >= deadline) return INTRO_DONE;
        plat_sleep_ms(deadline - now >= 8000 ? 8 : 1);
    }
}

static int play(const char *path, int w, int h, int silent)
{
    plm_t *movie = plm_create_with_filename(path);
    plm_frame_t *frame;
    int result = INTRO_DONE, width, height;
    uint32_t *pixels = NULL;
    plat_tex tex = 0;
    plat_sample sample = PLAT_SAMPLE_NONE;
    plat_voice voice = PLAT_VOICE_NONE;
    double fps;
    uint64_t start = 0, frames = 0;

    if (!movie) goto out;
    plm_set_audio_enabled(movie, 0);
    width = plm_get_width(movie);
    height = plm_get_height(movie);
    fps = plm_get_framerate(movie);
    if (width <= 0 || height <= 0 || !(fps > 0.0)) goto out;
    pixels = malloc((size_t)width * height * sizeof *pixels);
    if (!pixels) goto out;
    memset(pixels, 0xff, (size_t)width * height * sizeof *pixels);
    if (!silent && plm_get_num_audio_streams(movie) > 0) {
        sample = load_audio(path, &result);
        if (result != INTRO_DONE) goto out;
    }

    while ((frame = plm_decode_video(movie)) != NULL) {
        if (frames && (result = wait_frame(start + (uint64_t)(frames * 1000000.0 / fps))) != INTRO_DONE)
            break;
        plm_frame_to_rgba(frame, (uint8_t *)pixels, width * 4);
        if (!tex) {
            const uint32_t *levels[] = { pixels };
            tex = plat_gfx_tex_create((unsigned)width, (unsigned)height, levels, 1);
            if (!tex) break;
            printf("rally: intro: %s\n", path);
            if (sample != PLAT_SAMPLE_NONE) {
                voice = plat_audio_voice_alloc();
                if (voice != PLAT_VOICE_NONE) {
                    plat_audio_voice_bind(voice, sample);
                    plat_audio_voice_play(voice, 0);
                }
            }
            start = plat_time_us();
        } else {
            plat_gfx_tex_update(tex, pixels);
        }
        draw_video(tex, w, h, width, height);
        frames++;
    }
    if (frames && result == INTRO_DONE)
        result = wait_frame(start + (uint64_t)(frames * 1000000.0 / fps));
out:
    if (result == INTRO_DONE && !frames)
        fprintf(stderr, "rally: cannot play intro clip %s\n", path);
    if (voice != PLAT_VOICE_NONE) plat_audio_voice_free(voice);
    if (sample != PLAT_SAMPLE_NONE) plat_audio_sample_free(sample);
    if (tex) plat_gfx_tex_destroy(tex);
    free(pixels);
    if (movie) plm_destroy(movie);
    return result;
}

int intro_play(const char *assets, int w, int h, int silent)
{
    static const char *const clips[] = {
        "files/fmv/allogo.mpg", "files/fmv/mflogo.mpg", "files/fmv/intro.mpg"
    };
    vfs fs;
    char path[1100];
    size_t i;
    vfs_init(&fs, assets, NULL);
    for (i = 0; i < sizeof clips / sizeof clips[0]; i++) {
        int result = intro_input();
        if (result == INTRO_DONE && vfs_resolve(&fs, clips[i], path, sizeof path) == 0)
            result = play(path, w, h, silent);
        if (result != INTRO_DONE) {
            if (result == INTRO_SKIP) printf("rally: intro skipped\n");
            return result == INTRO_QUIT;
        }
    }
    return 0;
}
