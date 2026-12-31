import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "org.velox.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "org.velox.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 17
        versionName = "0.1.16"
        // Adresse du client Web Zouplin servi par le serveur (WEB_DIST).
        buildConfigField("String", "VELOX_URL", "\"https://chat.velox-panel.org\"")
        // true : l'interface Web vient des fichiers de l'APK (build « preview » de test), l'API reste celle du serveur.
        buildConfigField("boolean", "BUNDLED_WEB", "false")
        // Zouplin Beta : reliée au serveur d'essai d'un PC (voir BetaLink.kt).
        buildConfigField("boolean", "BETA", "false")
        buildConfigField("String", "BETA_HOST", "\"\"")
    }

    // Signature de publication : clÃ© locale hors du dÃ©pÃ´t (keystore.properties + release/*.jks).
    val keystoreFile = rootProject.file("keystore.properties")
    if (keystoreFile.exists()) {
        val ks = Properties().apply { keystoreFile.inputStream().use { load(it) } }
        signingConfigs {
            create("release") {
                storeFile = rootProject.file(ks.getProperty("storeFile"))
                storePassword = ks.getProperty("storePassword")
                keyAlias = ks.getProperty("keyAlias")
                keyPassword = ks.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        debug {
            // Ã‰mulateur Android : 10.0.2.2 = machine hÃ´te (serveur lancÃ© avec WEB_DIST).
            buildConfigField("String", "VELOX_URL", "\"http://10.0.2.2:8090\"")
        }
        release {
            isMinifyEnabled = true
            if (keystoreFile.exists()) signingConfig = signingConfigs.getByName("release")
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
        // APK de test : s'installe à côté de Zouplin (« Zouplin Test ») avec une interface Web embarquée
        // (recopiée à chaque compilation depuis apps/web/dist, voir previewWeb), pour essayer une nouvelle version sans toucher au site.
        create("preview") {
            initWith(getByName("release"))
            applicationIdSuffix = ".preview"
            versionNameSuffix = "-test"
            matchingFallbacks += listOf("release")
            buildConfigField("boolean", "BUNDLED_WEB", "true")
        }
        // Zouplin Beta : à côté de la vraie application. gradlew assembleBeta -PbetaHost=<adresse du PC>
        create("beta") {
            initWith(getByName("release"))
            applicationIdSuffix = ".beta"
            versionNameSuffix = "-beta"
            matchingFallbacks += listOf("release")
            buildConfigField("boolean", "BETA", "true")
            buildConfigField("String", "VELOX_URL", "\"http://localhost:8093\"")
            buildConfigField("String", "BETA_HOST", "\"${project.findProperty("betaHost") ?: ""}\"")
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

// L'interface embarquée dans l'APK de test est toujours celle du site actuel : une ancienne copie
// perdrait les correctifs de sécurité faits depuis.
val previewWeb = tasks.register<Sync>("previewWeb") {
    val dist = rootProject.file("../web/dist")
    val src = rootProject.file("../web/src")
    from(dist)
    into(layout.projectDirectory.dir("src/preview/assets/web"))
    doFirst {
        val built = dist.resolve("index.html").lastModified()
        val newest = src.walkTopDown().filter { it.isFile }.maxOfOrNull { it.lastModified() } ?: 0L
        if (built < newest) throw GradleException("Site non compilé ou plus ancien que ses sources : lancez « npm run build » dans apps/web")
    }
}
tasks.matching { it.name == "prePreviewBuild" }.configureEach { dependsOn(previewWeb) }

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    // Connexion WebSocket du service d'arriÃ¨re-plan (aucun service tiers type Firebase).
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
