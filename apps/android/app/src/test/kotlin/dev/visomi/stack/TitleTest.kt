package dev.visomi.stack

import java.io.File
import javax.xml.xpath.XPathFactory
import org.junit.Assert.assertEquals
import org.junit.Test
import org.xml.sax.InputSource

class TitleTest {
    @Test
    fun englishTitleMatchesTheApplicationName() {
        val xpath = XPathFactory.newInstance().newXPath()
        File("src/main/res/values/strings.xml").inputStream().use {
            val title = xpath.evaluate("/resources/string[@name='app_name']", InputSource(it))
            assertEquals("Visomi Stack", title)
        }
    }
}
