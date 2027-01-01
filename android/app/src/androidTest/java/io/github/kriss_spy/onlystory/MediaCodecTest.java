package io.github.kriss_spy.onlystory;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.media.MediaExtractor;
import android.media.MediaFormat;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.FFmpegSession;
import com.arthenica.ffmpegkit.ReturnCode;
import java.io.File;
import java.util.UUID;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Exercise the actual packaged demuxers, encoders and Android decoder metadata. */
@RunWith(AndroidJUnit4.class)
public class MediaCodecTest {
    private MediaJob job(String kind, int count) throws Exception {
        File cache = InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir();
        return new MediaJob(new File(cache, UUID.randomUUID().toString()), kind, count, false);
    }

    private void run(String... args) {
        FFmpegSession result = FFmpegKit.executeWithArguments(args);
        assertTrue(result.getOutput(), ReturnCode.isSuccess(result.getReturnCode()));
    }

    private void check(MediaJob job, String... mimeTypes) throws Exception {
        String[] args = job.arguments();
        args[2] = "info";
        run(args);
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(job.output.getPath());
            String tracks = "";
            for (int i = 0; i < extractor.getTrackCount(); i++) tracks += extractor.getTrackFormat(i).toString();
            assertEquals(tracks, mimeTypes.length, extractor.getTrackCount());
            for (int i = 0; i < mimeTypes.length; i++) {
                assertEquals(mimeTypes[i], extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME));
            }
            extractor.selectTrack(0);
            assertTrue(extractor.getSampleTime() >= 0);
        } finally {
            extractor.release();
        }
    }

    @Test public void criAudioToVorbis() throws Exception {
        MediaJob audio = job("adx", 1);
        try {
            run("-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "0.5",
                    "-f", "adx", audio.inputs[0].getPath());
            check(audio, "audio/vorbis");
        } finally {
            audio.delete();
        }
    }

    @Test public void separatedMovieAndSoundtrack() throws Exception {
        MediaJob movie = job("video", 2);
        try {
            run("-f", "lavfi", "-i", "color=c=red:size=640x480:rate=30", "-t", "0.5",
                    "-c:v", "mpeg4", "-f", "mp4", movie.inputs[0].getPath());
            run("-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "0.5",
                    "-c:a", "libvorbis", "-f", "ogg", movie.inputs[1].getPath());
            check(movie, "video/avc", "audio/mp4a-latm");
        } finally {
            movie.delete();
        }
    }
}
