package com.magicchat.sdk;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.os.Build;
import android.system.Os;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

/** 只处理内核已确认的静态头像，失败时保留 .part 原图。 */
final class AvatarThumbnail {
    private AvatarThumbnail() {}

    @SuppressWarnings("deprecation")
    static long create(File part, File temp, int maxEdge, int quality) throws Exception {
        String path = part.getPath();
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(path, opts);
        int width = opts.outWidth, height = opts.outHeight;
        int longest = Math.max(width, height);
        if (width <= 0 || height <= 0 || longest <= maxEdge) return 0;

        // 先按 2 的幂采样，避免为手机相机原图分配完整位图。
        opts.inJustDecodeBounds = false;
        opts.inSampleSize = Integer.highestOneBit(longest / maxEdge);
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        Bitmap decoded = BitmapFactory.decodeFile(path, opts);
        if (decoded == null) return 0;
        Bitmap thumbnail = null;
        try {
            double scale = (double) maxEdge / longest;
            Matrix transform = new Matrix();
            transform.setScale((float) Math.max(1, Math.round(width * scale)) / decoded.getWidth(),
                    (float) Math.max(1, Math.round(height * scale)) / decoded.getHeight());
            orient(transform, path);
            thumbnail = Bitmap.createBitmap(decoded, 0, 0, decoded.getWidth(), decoded.getHeight(), transform, true);
            Bitmap.CompressFormat format = Build.VERSION.SDK_INT >= 30
                    ? Bitmap.CompressFormat.WEBP_LOSSY : Bitmap.CompressFormat.WEBP;
            try (FileOutputStream out = new FileOutputStream(temp)) {
                if (!thumbnail.compress(format, quality, out)) return 0;
                out.getFD().sync();
            }
            long bytes = temp.length();
            if (bytes <= 0 || bytes >= part.length() || Thread.currentThread().isInterrupted()) return 0;
            opts.inJustDecodeBounds = true;
            opts.inSampleSize = 1;
            BitmapFactory.decodeFile(temp.getPath(), opts);
            if (!"image/webp".equals(opts.outMimeType) || opts.outWidth != thumbnail.getWidth()
                    || opts.outHeight != thumbnail.getHeight()) return 0;
            Os.rename(temp.getPath(), path);
            return bytes;
        } finally {
            if (thumbnail != null && thumbnail != decoded) thumbnail.recycle();
            decoded.recycle();
            temp.delete();
        }
    }

    // WebP 缓存不复制 EXIF，先把原始方向应用到像素上。
    private static void orient(Matrix transform, String path) {
        try {
            int orientation = new ExifInterface(path).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1);
            switch (orientation) {
                case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: transform.postScale(-1, 1); break;
                case ExifInterface.ORIENTATION_FLIP_VERTICAL: transform.postScale(1, -1); break;
                case ExifInterface.ORIENTATION_ROTATE_180: transform.postRotate(180); break;
                case ExifInterface.ORIENTATION_ROTATE_90: transform.postRotate(90); break;
                case ExifInterface.ORIENTATION_ROTATE_270: transform.postRotate(270); break;
                case ExifInterface.ORIENTATION_TRANSPOSE:
                    transform.postRotate(90); transform.postScale(-1, 1); break;
                case ExifInterface.ORIENTATION_TRANSVERSE:
                    transform.postRotate(270); transform.postScale(-1, 1); break;
            }
        } catch (IOException ignored) {
            // 旧系统可能无法读取 PNG/WebP 的 EXIF。
        }
    }
}
