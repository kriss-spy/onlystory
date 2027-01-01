package io.github.kriss_spy.onlystory;

import static org.junit.Assert.*;

import java.io.File;
import java.nio.file.Files;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class MediaJobTest {
    @Rule public TemporaryFolder scratch = new TemporaryFolder();

    private MediaJob job(String kind, int count, boolean visualOnly) throws Exception {
        return new MediaJob(new File(scratch.getRoot(), "job"), kind, count, visualOnly);
    }

    @Test public void rejectsPlaylistsAndExternalPaths() throws Exception {
        MediaJob movie = job("video", 1, true);
        Files.write(movie.inputs[0].toPath(), "ffconcat version 1.0\nfile '/other/file'".getBytes(StandardCharsets.UTF_8));
        assertThrows(java.io.IOException.class, movie::arguments);
        movie.delete();
        assertFalse(movie.dir.exists());
        assertThrows(java.io.IOException.class, () -> job("concat-audio", 17, false));
        assertThrows(java.io.IOException.class, () -> job("video", 2, true));
        assertThrows(java.io.IOException.class, () -> job("file", 1, false));
    }

    @Test public void mapsMovAndOggSoundtrackToAvcAndAac() throws Exception {
        MediaJob movie = job("video", 2, false);
        Files.write(movie.inputs[0].toPath(), "0000ftypisom".getBytes(StandardCharsets.UTF_8));
        Files.write(movie.inputs[1].toPath(), "OggS".getBytes(StandardCharsets.UTF_8));
        List<String> args = Arrays.asList(movie.arguments());
        assertTrue(args.containsAll(Arrays.asList("mov", "ogg", "0:v:0", "1:a:0", "h264_mediacodec", "aac")));
    }

    @Test public void remuxesSilentGlobalVp9() throws Exception {
        MediaJob movie = job("video", 1, true);
        Files.write(movie.inputs[0].toPath(), new byte[]{0x1a, 0x45, (byte)0xdf, (byte)0xa3});
        List<String> args = Arrays.asList(movie.arguments());
        assertTrue(args.containsAll(Arrays.asList("matroska", "-an", "copy")));
        assertFalse(args.contains("aac"));
    }

    @Test public void concatenatesVoicesWithoutReadingAPlaylist() throws Exception {
        MediaJob job = job("concat-audio", 2, false);
        for (File file : job.inputs) Files.write(file.toPath(), "OggS".getBytes(StandardCharsets.UTF_8));
        List<String> args = Arrays.asList(job.arguments());
        assertTrue(args.contains("[0:a:0][1:a:0]concat=n=2:v=0:a=1"));
        assertTrue(args.contains("libvorbis"));
    }

    @Test public void validatesCriSignatures() throws Exception {
        MediaJob adx = job("adx", 1, false);
        Files.write(adx.inputs[0].toPath(), new byte[]{(byte)0x80, 0, 0, 0});
        assertTrue(Arrays.asList(adx.arguments()).contains("adx"));
        adx.delete();
        MediaJob hca = job("hca", 1, false);
        Files.write(hca.inputs[0].toPath(), new byte[]{(byte)0xc8, 0x43, 0x41, 0});
        assertTrue(Arrays.asList(hca.arguments()).contains("hca"));
        Files.write(hca.inputs[0].toPath(), "OggS".getBytes(StandardCharsets.UTF_8));
        assertThrows(java.io.IOException.class, hca::arguments);
    }
}
