//! Farbe eines Covers für seinen Rücken im Regal: die Bauhaus-Farbe, die ihm am nächsten kommt.
//!
//! Gelb fehlt, weil es im Regal fünf Sterne bedeutet. Die Datei hängt nur an `image`, auch Apps ohne dieses Crate nutzen sie.

use std::io::Cursor;

use image::{imageops::FilterType, DynamicImage, ImageReader, Limits};

/// Größere Bilder braucht ein Rücken nicht. Die Grenze hält eine gebaute Datei vom Arbeitsspeicher fern.
const MAX_SIDE: u32 = 6000;

/// Farbe eines Bildes als Datei. `None`, wenn es sich nicht lesen lässt.
pub fn of_bytes(bytes: &[u8]) -> Option<&'static str> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(128 << 20);
    reader.limits(limits);
    reader.decode().ok().map(|image| tone(&image))
}

/// `red`, `green`, `blue`, `ink` oder `paper`, wie `tone` in `shelf.js`.
fn tone(image: &DynamicImage) -> &'static str {
    let small = image.resize_exact(24, 36, FilterType::Triangle).to_rgb8();
    let [mut red, mut green, mut blue, mut ink, mut paper] = [0.0_f32; 5];
    for pixel in small.pixels() {
        let [r, g, b] = pixel.0.map(|c| f32::from(c) / 255.0);
        let (max, min) = (r.max(g).max(b), r.min(g).min(b));
        let chroma = max - min;
        if chroma < 0.16 {
            *(if max < 0.45 { &mut ink } else { &mut paper }) += 1.0;
            continue;
        }
        let hue = 60.0
            * if max == r {
                ((g - b) / chroma).rem_euclid(6.0)
            } else if max == g {
                (b - r) / chroma + 2.0
            } else {
                (r - g) / chroma + 4.0
            };
        // Kräftige Farben prägen ein Cover mehr als graue Flächen.
        let weight = 0.8 + 2.5 * chroma;
        match hue {
            // Gelb und helles Beige stehen dem Papier am nächsten.
            h if (36.0..72.0).contains(&h) => paper += 1.0,
            h if (72.0..168.0).contains(&h) => green += weight,
            h if (168.0..285.0).contains(&h) => blue += weight,
            _ => red += weight,
        }
    }
    [("red", red), ("green", green), ("blue", blue), ("ink", ink), ("paper", paper)].into_iter().max_by(|a, b| a.1.total_cmp(&b.1)).map_or("paper", |(name, _)| name)
}

#[cfg(test)]
mod tests {
    use image::{Rgb, RgbImage};

    use super::*;

    /// Ein Cover aus zwei Flächen, die zweite nimmt das untere Viertel ein.
    fn cover(main: [u8; 3], rest: [u8; 3]) -> &'static str {
        tone(&DynamicImage::ImageRgb8(RgbImage::from_fn(200, 300, |_, y| Rgb(if y < 225 { main } else { rest }))))
    }

    #[test]
    fn cover_bekommen_die_naechste_farbe() {
        for (main, want) in [
            ([200, 30, 30], "red"),
            ([230, 110, 30], "red"),
            ([20, 60, 160], "blue"),
            ([90, 170, 200], "blue"),
            ([30, 110, 60], "green"),
            ([15, 15, 20], "ink"),
            ([245, 240, 230], "paper"),
            ([240, 200, 20], "paper"),
        ] {
            assert_eq!(cover(main, [128, 128, 128]), want, "{main:?}");
        }
        // Rot auf Schwarz wird rot, wenn es genug Fläche hat, ein Rest von einem Viertel auf Blau ändert nichts.
        assert_eq!(cover([20, 60, 160], [245, 245, 245]), "blue");
        let mut file = Cursor::new(Vec::new());
        RgbImage::from_pixel(60, 90, Rgb([20, 60, 160])).write_to(&mut file, image::ImageFormat::Png).unwrap();
        assert_eq!((of_bytes(file.get_ref()), of_bytes(b"kein Bild")), (Some("blue"), None));
    }
}
