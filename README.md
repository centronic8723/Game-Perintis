# Merintis: Hidup dari Nol (server akun + simpanan)

Satu server kecil yang menyajikan game dan menyimpan akun serta progres tiap pemain di PostgreSQL.

## Isi folder

- `server.js`: server (daftar, masuk, simpan, muat, admin)
- `public/index.html`: game-nya
- `package.json`, `package-lock.json`: daftar pustaka yang dipasang otomatis oleh Railway

## Pasang di Railway

1. **GitHub:** buat repo baru (boleh privat), lalu upload semua isi folder ini. Pastikan `server.js` dan `package.json` ada di halaman depan repo, bukan di dalam subfolder.
2. **Railway:** New Project, pilih Deploy from GitHub repo, pilih repo tadi.
3. **Database:** di proyek yang sama, tekan New (atau Create), pilih Database, pilih PostgreSQL.
4. **Variabel:** buka service game-nya (bukan Postgres), tab Variables, tambahkan:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `JWT_SECRET` = teks acak panjang buatanmu sendiri (minimal 40 karakter, jangan dibagikan)
   - `ADMIN_KEY` = teks acak lain (minimal 20 karakter), dipakai untuk reset password pemain
5. **Alamat publik:** service game, tab Settings, bagian Networking, tekan Generate Domain.
6. Buka alamat itu di HP. Daftar akun, main sebentar, tutup, buka lagi, lalu tekan Lanjutkan.

Kalau gagal jalan, buka tab Deployments lalu View Logs. Pesan yang diawali `[GAGAL]` menjelaskan apa yang kurang.

## Reset password pemain yang lupa

Jalankan di Terminal (ganti alamat, kunci, username, dan password baru):

```
curl -X POST https://ALAMAT-KAMU.up.railway.app/api/admin/reset \
  -H "Content-Type: application/json" -H "x-admin-key: ADMIN_KEY_KAMU" \
  -d '{"username":"namapemain","password":"passwordbaru"}'
```

Lihat daftar pemain:

```
curl https://ALAMAT-KAMU.up.railway.app/api/admin/pemain -H "x-admin-key: ADMIN_KEY_KAMU"
```

## Catatan

- Password pemain disimpan sebagai hash bcrypt, bukan teks asli.
- Kalau satu akun dibuka di dua perangkat, perangkat yang ketinggalan akan ditanya mau pakai simpanan yang mana, jadi progres tidak saling menimpa diam-diam.
- Simpanan dikirim dari perangkat pemain, jadi belum tahan cheat. Ini perlu dibenahi sebelum ada papan peringkat.
