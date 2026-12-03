# Push notifications setup

The Test Batch Flutter app already requests Android notification permission and registers student/faculty FCM device tokens after login. The backend sends event notifications for Test Batch test posting, student registration, attendance, and marks.

## 1. Firebase Android app

The repository already contains `android/app/google-services.json` for Firebase project `intellekt-58d37`, with the Android package `com.example.intellekt_mobile`. Do not replace it unless the Firebase project/package is intentionally changed.

In Firebase Console, open this project and confirm Firebase Cloud Messaging is enabled.

## 2. Configure Firebase Admin on the Test Batch Railway service

The backend needs a Firebase service-account private key to send push notifications.

1. Firebase Console -> Project settings -> Service accounts -> Generate new private key.
2. Keep the downloaded JSON private. Never commit it to Git or share it in chat.
3. In the **Test Batch backend service only** in Railway, add one of these variables:

   - `FIREBASE_SERVICE_ACCOUNT_JSON`: the complete service-account JSON as a single-line JSON string; or
   - `FIREBASE_SERVICE_ACCOUNT_BASE64`: the Base64 encoding of that JSON.

   The backend supports either variable. Do not add the key to the production Railway project.

For local testing, place the JSON in `server/.env` as `FIREBASE_SERVICE_ACCOUNT_JSON` (keep `.env` out of Git).

## 3. Device registration

From the project folder:

```powershell
flutter pub get
```

Build and install the APK on an Android phone, allow notification permission, and sign in once as a student and once as a faculty/admin account on the respective devices. The app registers each FCM token with the Test Batch backend.

The backend creates the `student_device_tokens` table automatically. Faculty token storage and the faculty notification table must be present from the Test Batch notification migrations.

## 4. Notification events

- Faculty posts a Test Batch test: eligible students matching the test class and board receive a push notification.
- Student registers for a Test Batch test: faculty and Test Batch admins receive a notification.
- Faculty saves attendance: each affected student receives their Present/Absent result.
- Faculty saves marks: each affected student receives a marks-published notification.

Notifications appear in the Android notification shade when the app is in the background. When the app is open, the app displays a local notification.

## 5. Verify the backend

After deploying to the **Test Batch Railway service**, check its logs for:

```text
Firebase Cloud Messaging initialized
```

If the log says push notifications are disabled, configure one of the service-account variables above and redeploy/restart the Test Batch service.

Test on Android phones, not in a desktop browser. Do not modify or deploy to production for this work.
