package io.github.kriss_spy.onlystory;

import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

final class MediaJob {
    static final int MAX_OUTPUT = 256 * 1024 * 1024;
    final File dir;
    final File[] inputs;
    final File output;
    final String kind;
    final boolean visualOnly;
    final int limit;
    int size;

    MediaJob(File dir, String kind, int count, boolean visualOnly) throws IOException {
        boolean video = kind.equals("video");
        boolean voices = kind.equals("concat-audio");
        if ((!video && !voices && !kind.equals("hca") && !kind.equals("adx")) ||
                count < 1 || count > (voices ? 16 : video ? 2 : 1) ||
                (visualOnly && (!video || count != 1))) {
            throw new IOException("Invalid media job.");
        }
        if (!dir.mkdir()) throw new IOException("Cannot create media workspace.");
        this.dir = dir;
        this.kind = kind;
        this.visualOnly = visualOnly;
        limit = video ? MAX_OUTPUT : 32 * 1024 * 1024;
        inputs = new File[count];
        for (int i = 0; i < count; i++) inputs[i] = new File(dir, "input-" + i);
        output = new File(dir, video ? "result.mp4" : "result.ogg");
    }

    // Pin demuxers, including for local imports, to prevent nested network or
    // file reads via FFmpeg's playlist and concat script autodetection.
    private String format(int i) throws IOException {
        try (DataInputStream source = new DataInputStream(new FileInputStream(inputs[i]))) {
            int magic = source.readInt();
            if (kind.equals("video") && i == 0) {
                if (magic == 0x1a45dfa3) return "matroska";
                if (source.readInt() == 0x66747970) return "mov";
            } else if (kind.equals("hca")) {
                if ((magic & 0x7f7f7fff) == 0x48434100) return "hca";
            } else if (kind.equals("adx")) {
                if ((magic >>> 16) == 0x8000) return "adx";
            } else if (magic == 0x4f676753) {
                return "ogg";
            }
            throw new IOException("Invalid " + kind + " input.");
        }
    }

    String[] arguments() throws IOException {
        List<String> args = new ArrayList<>(Arrays.asList("-nostdin", "-v", "error", "-y"));
        String videoFormat = null;
        for (int i = 0; i < inputs.length; i++) {
            String format = format(i);
            if (i == 0) videoFormat = format;
            args.addAll(Arrays.asList("-protocol_whitelist", "file", "-f", format, "-threads", "2",
                    "-i", inputs[i].getAbsolutePath()));
        }
        if (kind.equals("video")) {
            args.addAll(Arrays.asList("-map", "0:v:0"));
            if (visualOnly) args.add("-an");
            else args.addAll(Arrays.asList("-map", inputs.length > 1 ? "1:a:0" : "0:a:0?",
                    "-c:a", "aac", "-b:a", "192k"));
            // Global catalog WebM uses VP9, already supported in Android WebView.
            // Convert JP's HEVC to AVC using Android's native encoder.
            if ("matroska".equals(videoFormat)) args.addAll(Arrays.asList("-c:v", "copy"));
            else {
                // Let MP4 read the AVC configuration from the first real frame.
                // Sending the MediaCodec dummy frame for global headers can
                // leave Android's encoder at EOF before any real output.
                args.addAll(Arrays.asList("-c:v", "h264_mediacodec", "-pix_fmt", "nv12",
                        "-b:v", "5M", "-flags:v", "-global_header", "-bsf:v", "extract_extradata"));
            }
            args.addAll(Arrays.asList("-abort_on", "empty_output_stream"));
            args.addAll(Arrays.asList("-movflags", "+faststart"));
        } else {
            if (inputs.length > 1) {
                StringBuilder filter = new StringBuilder();
                for (int i = 0; i < inputs.length; i++) filter.append("[").append(i).append(":a:0]");
                filter.append("concat=n=").append(inputs.length).append(":v=0:a=1");
                args.addAll(Arrays.asList("-filter_complex", filter.toString()));
            } else {
                args.addAll(Arrays.asList("-map", "0:a:0"));
            }
            args.addAll(Arrays.asList("-c:a", "libvorbis", "-q:a", "5"));
        }
        args.addAll(Arrays.asList("-map_metadata", "-1", "-map_chapters", "-1",
                "-fs", String.valueOf(MAX_OUTPUT), output.getAbsolutePath()));
        return args.toArray(new String[0]);
    }

    void delete() {
        for (File file : inputs) file.delete();
        output.delete();
        dir.delete();
    }
}
