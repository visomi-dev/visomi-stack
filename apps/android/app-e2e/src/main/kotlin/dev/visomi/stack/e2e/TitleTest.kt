package dev.visomi.stack.e2e

import android.app.Activity
import android.content.Intent
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class TitleTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    @Test
    fun showsAccessibleTitle() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val launch = Intent(Intent.ACTION_MAIN)
            .setClassName(context, "dev.visomi.stack.MainActivity")

        ActivityScenario.launch<Activity>(launch).use {
            compose.onNodeWithText("Visomi Stack")
                .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
                .assertIsDisplayed()
        }
    }
}
